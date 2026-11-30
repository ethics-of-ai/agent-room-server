import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  MAX_PERMISSION_OPTION_ID_LENGTH,
  MAX_PERMISSION_REQUEST_ID_LENGTH
} from "../runner/shared/PendingPermissionRequests";
import {
  MAX_QUESTION_DISCUSSION_LENGTH,
  MAX_QUESTION_ID_LENGTH,
  MAX_QUESTION_OPTIONS,
  MAX_QUESTION_SETS
} from "../runner/shared/PendingQuestionRequests";
import { AgentAttachmentError, AgentAttachmentStore, maxAgentAttachmentBytes } from "../agent/AgentAttachmentStore";
import { AgentSessionError, AgentSessionService } from "../agent/AgentSessionService";
import { ChildThreadError } from "../children/ChildThreadError";
import { sendRefusal } from "./refusals";
import type { ChildThreadService } from "../children/ChildThreadService";
import { BACKGROUND_TASK_LIMITS } from "../domain/backgroundWork";
import { THREAD_TITLE_MAX_CHARACTERS } from "../domain/threadTitles";
import { agentRunnerKindSchema, agentTurnContextSchema, codingAgentTurnSettingsSchema } from "../domain/schemas";
import type { ServiceConfig } from "../domain/models";
import { PLAN_SNAPSHOT_SCHEMA_VERSION } from "../plans/planTools";
import { TURN_SUGGESTION_SCHEMA_VERSION } from "../suggestions/turnSuggestionModel";
import { authorizedForRead } from "./readAuthorization";

const createSessionPayloadSchema = z.object({
  workspaceId: z.string().trim().min(1),
  runnerKind: agentRunnerKindSchema.optional(),
  gitBranch: z.string().trim().min(1).max(240).optional(),
  settings: codingAgentTurnSettingsSchema.optional(),
  title: z.string().trim().min(1).max(THREAD_TITLE_MAX_CHARACTERS).optional()
});

const sessionParamsSchema = z.object({
  sessionId: z.string().trim().min(1)
});

// A suggestion id the service minted. Bounded like any opaque id from a client.
const dismissSuggestionSchema = z.object({ suggestionId: z.string().min(1).max(128) }).strict();

const permissionParamsSchema = z.object({
  sessionId: z.string().trim().min(1),
  requestId: z.string().trim().min(1).max(MAX_PERMISSION_REQUEST_ID_LENGTH)
});

// An option id the *agent* minted, so the bound matches what the canonical
// mapper clamps an option to rather than being a guess about agent id shapes.
const answerPermissionPayloadSchema = z.object({
  // Opaque agent id: preserve leading/trailing whitespace exactly rather than
  // changing the value between the advertised option and the pending store.
  optionId: z.string().min(1).max(MAX_PERMISSION_OPTION_ID_LENGTH)
});

const questionParamsSchema = z.object({
  sessionId: z.string().trim().min(1),
  requestId: z.string().trim().min(1).max(MAX_QUESTION_ID_LENGTH)
});

const backgroundTaskParamsSchema = z.object({
  sessionId: z.string().trim().min(1),
  taskId: z.string().trim().min(1).max(BACKGROUND_TASK_LIMITS.text)
});

// Every id here is AgentRoom-minted and checked by the runner against the sets
// it is holding; the bounds exist so the route cannot be used to push an
// arbitrary string at the pending store, not because the backend mints long
// ones. Free text is the person's own words and is bounded by length only.
const answerQuestionPayloadSchema = z.object({
  answers: z
    .array(
      z.object({
        setId: z.string().min(1).max(MAX_QUESTION_ID_LENGTH),
        selectedOptionIds: z.array(z.string().min(1).max(MAX_QUESTION_ID_LENGTH)).max(MAX_QUESTION_OPTIONS).default([]),
        discussion: z.string().max(MAX_QUESTION_DISCUSSION_LENGTH).optional()
      })
    )
    .min(1)
    .max(MAX_QUESTION_SETS)
});

const startTurnPayloadSchema = z.object({
  message: z.string().trim().min(1),
  context: agentTurnContextSchema.optional(),
  settings: codingAgentTurnSettingsSchema.optional()
});

export async function registerAgentSessionRoutes(
  app: FastifyInstance,
  agentSessions: AgentSessionService,
  attachments: AgentAttachmentStore,
  config: ServiceConfig,
  /** Refuses deleting an open child or a parent with open children; absent deletes unguarded. */
  children?: Pick<ChildThreadService, "guardSessionDelete">
): Promise<void> {
  app.get("/api/agent-sessions", async (request, reply) => {
    // Session summaries carry lastMessage, which can contain user or model
    // text. Treat the list as a content read when auth is configured.
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    return { sessions: agentSessions.listSessions() };
  });

  app.get("/api/agent-sessions/:sessionId", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const session = agentSessions.getSession(sessionId);
    if (!session) return reply.code(404).send({ error: "Agent session was not found" });
    return { session };
  });

  app.get("/api/agent-sessions/:sessionId/messages", async (request, reply) => {
    // Session transcripts expose user/assistant content, so they require the
    // bearer token when AUTH_TOKEN is configured, like workspace reads.
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const messages = agentSessions.listSessionMessages(sessionId);
    if (!messages) return reply.code(404).send({ error: "Agent session was not found" });
    return { messages };
  });

  // The thread's plan: model-authored objective, steps, notes, and summary, so
  // it is a content read like the transcript. Mutation receipts never leave
  // the backend, and there is deliberately no mutating plan route: plans change
  // only through the agent's bound tools. While a plan write's outcome is
  // unresolved there is no authoritative snapshot, which is a 503 rather than
  // an absent plan.
  app.get("/api/agent-sessions/:sessionId/plan", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const read = await agentSessions.readPlan(sessionId);
    if (!read) return reply.code(404).send({ error: "Agent session was not found" });
    if (read.kind === "unavailable") {
      return reply.code(503).send({ error: "This thread's plan state is being recovered; retry shortly" });
    }
    return { schemaVersion: PLAN_SNAPSHOT_SCHEMA_VERSION, plan: read.plan };
  });

  // The thread's turn suggestion: a model-authored question, button messages,
  // and draft, so it is a content read like the plan. Memory only: null after
  // a backend restart, after the next turn starts, and while the setting is off.
  app.get("/api/agent-sessions/:sessionId/suggestion", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    if (!agentSessions.getSession(sessionId)) return reply.code(404).send({ error: "Agent session was not found" });
    return { schemaVersion: TURN_SUGGESTION_SCHEMA_VERSION, suggestion: agentSessions.turnTools.suggestions.read(sessionId) };
  });

  // Dismiss the suggestion through the backend so it clears in every window.
  // An id that is no longer current is a success with nothing changed.
  app.post("/api/agent-sessions/:sessionId/suggestion/dismiss", async (request, reply) => {
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const parsed = dismissSuggestionSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid suggestion dismissal payload" });
    if (!agentSessions.getSession(sessionId)) return reply.code(404).send({ error: "Agent session was not found" });
    agentSessions.turnTools.suggestions.dismiss(sessionId, parsed.data.suggestionId);
    return { schemaVersion: TURN_SUGGESTION_SCHEMA_VERSION, suggestion: null };
  });

  // Each turn's last native checklist, the short horizon beside the plan. Item
  // text is model-authored, so the read is gated like the transcript.
  app.get("/api/agent-sessions/:sessionId/checklists", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const checklists = agentSessions.listTurnChecklists(sessionId);
    if (!checklists) return reply.code(404).send({ error: "Agent session was not found" });
    return { checklists };
  });

  app.get("/api/agent-sessions/:sessionId/artifacts", async (request, reply) => {
    // Artifacts carry model-authored content; gate the read behind bearer auth
    // when AUTH_TOKEN is configured, consistent with messages and workspace reads.
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const artifacts = agentSessions.listSessionArtifacts(sessionId);
    if (!artifacts) return reply.code(404).send({ error: "Agent session was not found" });
    return { artifacts };
  });

  app.delete("/api/agent-sessions/:sessionId", async (request, reply) => {
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const remove = () => agentSessions.deleteSession(sessionId);
    try {
      await (children ? children.guardSessionDelete(sessionId, remove) : remove());
      return reply.code(204).send();
    } catch (error) {
      if (error instanceof AgentSessionError || error instanceof ChildThreadError) return sendRefusal(reply, error);
      throw error;
    }
  });

  app.post("/api/agent-sessions", async (request, reply) => {
    const parsed = createSessionPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid agent session payload" });
    }

    try {
      const session = await agentSessions.createSession(parsed.data);
      return reply.code(201).send({ session });
    } catch (error) {
      if (error instanceof AgentSessionError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.post("/api/agent-sessions/:sessionId/turns", async (request, reply) => {
    const startedAtMs = Date.now();
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const parsed = startTurnPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid agent turn payload" });
    }

    try {
      const turn = await agentSessions.startTurn({
        sessionId,
        message: parsed.data.message,
        context: parsed.data.context,
        settings: parsed.data.settings
      });
      request.log.info({
        sessionId,
        turnId: turn.id,
        acceptDurationMs: Date.now() - startedAtMs,
        contextPathCount: parsed.data.context?.paths?.length ?? 0,
        attachmentCount: parsed.data.context?.attachments?.length ?? 0
      }, "Agent turn HTTP request accepted");
      return reply.code(202).send({ turn });
    } catch (error) {
      if (error instanceof AgentSessionError) return sendRefusal(reply, error);
      if (error instanceof AgentAttachmentError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.post("/api/agent-sessions/:sessionId/attachments", async (request, reply) => {
    const { sessionId } = sessionParamsSchema.parse(request.params);
    try {
      const file = await request.file({
        limits: {
          files: 1,
          fileSize: maxAgentAttachmentBytes
        }
      });
      if (!file) {
        return reply.code(400).send({ error: "Attachment file is required" });
      }
      const attachment = await attachments.storeImage({
        sessionId,
        sourceName: file.filename,
        contentType: file.mimetype,
        data: await file.toBuffer()
      });
      return reply.code(201).send({ attachment });
    } catch (error) {
      if (error instanceof AgentAttachmentError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      if (error instanceof Error && error.message.toLowerCase().includes("file too large")) {
        return reply.code(413).send({ error: "Attachment file is too large" });
      }
      throw error;
    }
  });

  // Answer a permission request a runner raised mid-turn. Deliberately not a
  // "run this" endpoint by another name: it selects one of the options the
  // agent itself offered for one outstanding request, and can express nothing
  // else. Mutating, so the global preHandler requires the bearer token when
  // AUTH_TOKEN is configured.
  app.post("/api/agent-sessions/:sessionId/permissions/:requestId", async (request, reply) => {
    const { sessionId, requestId } = permissionParamsSchema.parse(request.params);
    const parsed = answerPermissionPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid permission answer payload" });
    }
    try {
      const session = agentSessions.answerPermissionRequest({
        sessionId,
        requestId,
        optionId: parsed.data.optionId
      });
      return { session };
    } catch (error) {
      if (error instanceof AgentSessionError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  // Answer a clarifying-question batch a runner raised mid-turn: selections
  // from the sets the agent offered, and the person's own free text where a set
  // invited it. A set the body omits stays unanswered. Mutating, so the global
  // preHandler requires the bearer token when AUTH_TOKEN is configured.
  app.post("/api/agent-sessions/:sessionId/questions/:requestId", async (request, reply) => {
    const { sessionId, requestId } = questionParamsSchema.parse(request.params);
    const parsed = answerQuestionPayloadSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid question answer payload" });
    }
    try {
      const session = agentSessions.answerQuestionRequest({
        sessionId,
        requestId,
        answers: parsed.data.answers
      });
      return { session };
    } catch (error) {
      if (error instanceof AgentSessionError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  // The clarifying-question batches a session still holds open, so a client
  // that connects after the recent-event replay rolled over can still render
  // and answer them. Question text is model-authored content, so it requires
  // the bearer token when AUTH_TOKEN is configured, like the transcript read.
  app.get("/api/agent-sessions/:sessionId/questions", async (request, reply) => {
    if (!authorizedForRead(request.headers.authorization, config)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const { sessionId } = sessionParamsSchema.parse(request.params);
    const questions = agentSessions.listOutstandingQuestions(sessionId);
    if (!questions) return reply.code(404).send({ error: "Agent session was not found" });
    return { questions };
  });

  // Stop one live background task the session's runner reports. Mutating, so
  // the global preHandler requires the bearer token when AUTH_TOKEN is set.
  app.post("/api/agent-sessions/:sessionId/background-tasks/:taskId/stop", async (request, reply) => {
    const { sessionId, taskId } = backgroundTaskParamsSchema.parse(request.params);
    try {
      return { session: await agentSessions.stopBackgroundTask(sessionId, taskId) };
    } catch (error) {
      if (error instanceof AgentSessionError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });

  app.post("/api/agent-sessions/:sessionId/cancel", async (request, reply) => {
    const { sessionId } = sessionParamsSchema.parse(request.params);
    try {
      const session = await agentSessions.cancelTurn(sessionId);
      return { session };
    } catch (error) {
      if (error instanceof AgentSessionError) {
        return reply.code(error.statusCode).send({ error: error.message });
      }
      throw error;
    }
  });
}
