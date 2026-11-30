import type { AgentSession, AgentSessionMessageContext, AgentTurnContext, ServiceConfig } from "../domain/models";
import type { AgentRunnerInputPart } from "../runner/AgentRunner";
import { runnerDescriptor } from "../runner/registry";
import { WorkspaceExplorer, WorkspaceExplorerError } from "../workspace/WorkspaceExplorer";
import { AgentAttachmentError, AgentAttachmentStore } from "./AgentAttachmentStore";
import { turnChecklistReminder } from "./turnChecklistReminder";

export interface AssembledAgentTurnInput {
  prompt: string;
  inputParts: AgentRunnerInputPart[];
  messageContext?: AgentSessionMessageContext;
  acknowledgePromptContext?(): void;
}

export class AgentTurnContextAssemblyError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400
  ) {
    super(message);
  }
}

export class AgentTurnContextAssembler {
  constructor(
    private readonly deps: {
      workspaceExplorer: Pick<WorkspaceExplorer, "promptWithContext">;
      attachments: Pick<AgentAttachmentStore, "contextAttachmentsForTurn" | "inputPartsForTurn">;
      // Prepended to every assembled prompt when artifacts are enabled; omitted
      // (undefined) disables the in-band artifact convention for prompts.
      artifactInstruction?: string;
      // Kill switch for the descriptor-owned prompt contract. Native adapters
      // receive no copy: their own protocol supplies the ask mechanism.
      clarifyingQuestionsEnabled?: boolean;
      runnerConfig?: ServiceConfig;
      // Standing spatial-diagram contract, prepended when the scene engine is
      // enabled; omitted (undefined) disables it. claude_code turns skip it
      // here because their runner delivers the same string once via the SDK
      // session's system prompt (runner/claudeCode/settings.ts) — per-turn injection
      // would double-deliver it.
      diagramInstruction?: string;
      // Volatile counterpart to that contract: what the human adjusted in a
      // diagram's override layer since this session's last turn. Unlike the
      // contract it goes to BOTH runner kinds per turn — a value that changes
      // between turns cannot live in Claude Code's stable, cached system prompt,
      // where it would both spoil the cache and go stale.
      diagramHumanEdits?: {
        prepareSummaryForTurn(session: AgentSession): Promise<{ summary?: string; acknowledge(): void } | undefined>;
      };
      // The other volatile diagram injection reports how diagrams written by
      // this session's last turn actually rendered: validation errors and
      // compose warnings gathered at that turn's
      // settlement. Same flag, same delivery rules as the human-edit summary:
      // per turn, for any runner, consumed only when the turn is accepted.
      // Async because preparation waits out the session's in-flight settlement
      // reads (it never starts one), so an immediate follow-up turn still
      // carries the previous turn's feedback.
      diagramRenderFeedback?: {
        prepareSummaryForTurn(session: AgentSession): Promise<{ summary?: string; acknowledge(): void } | undefined>;
      };
      // Thread plans: a standing tool instruction, placed by descriptor
      // policy like the diagram contract, and volatile per-turn plan context
      // that rides every runner's turn prompt. Read after the session's
      // pending plan settlement, so the context never shows the previous
      // turn's plan as still running.
      planPrompt?: {
        promptForTurn(session: AgentSession): Promise<{ standing?: string; context?: string }>;
      };
      // Child reports that the wake budget, or a parent that could not
      // continue, held back. Volatile like the diagram summaries: per turn,
      // for any runner, dropped only when the turn is accepted. A wake takes
      // its reports out before it starts, so only a person's turn gets any.
      childReports?: {
        prepareSummaryForTurn(session: AgentSession): Promise<{ summary?: string; acknowledge(): void } | undefined>;
      };
    }
  ) {}

  async assemble(input: {
    session: AgentSession;
    message: string;
    context?: AgentTurnContext;
  }): Promise<AssembledAgentTurnInput> {
    try {
      const contextPrompt = await this.deps.workspaceExplorer.promptWithContext(
        input.session.workspaceId,
        input.message,
        input.context?.paths
      );
      const humanEditSummary = await this.deps.diagramHumanEdits?.prepareSummaryForTurn(input.session);
      // Render feedback precedes the human-edit summary: it closes the loop on
      // the agent's own last write before the prompt moves on to what the human
      // changed since.
      const renderFeedback = await this.deps.diagramRenderFeedback?.prepareSummaryForTurn(input.session);
      const planPrompt = await this.deps.planPrompt?.promptForTurn(input.session);
      const childReports = await this.deps.childReports?.prepareSummaryForTurn(input.session);
      // The standing diagram contract is constant, so a runner whose descriptor
      // says `system` has already had it installed once by its own adapter
      // (Claude Code appends it to the cached SDK system prompt); repeating it
      // per turn would spoil that cache. Everything after the standing values
      // rides the turn prompt for every runner kind: render feedback, the
      // human-edit summary, plan context and child reports change between turns,
      // and the checklist reminder is per turn on purpose (see
      // `RunnerPromptDelivery`).
      const descriptor = runnerDescriptor(input.session.runnerKind);
      const standingInstructionsRideTheTurn = descriptor.promptDelivery === "turn";
      const questionChannel = descriptor.clarifyingQuestions;
      const questionInstruction =
        this.deps.clarifyingQuestionsEnabled !== false && questionChannel.mode === "prompt_contract"
          && !(this.deps.runnerConfig && questionChannel.nativeWhen?.(this.deps.runnerConfig))
          ? questionChannel.instruction
          : undefined;
      const instructions = [
        this.deps.artifactInstruction,
        questionInstruction,
        standingInstructionsRideTheTurn ? this.deps.diagramInstruction : undefined,
        standingInstructionsRideTheTurn ? planPrompt?.standing : undefined,
        renderFeedback?.summary,
        humanEditSummary?.summary,
        planPrompt?.context,
        childReports?.summary,
        turnChecklistReminder(descriptor, this.deps.runnerConfig)
      ].filter((value): value is string => value !== undefined);
      const prompt = [...instructions, contextPrompt].join("\n\n");
      const inputParts = await this.deps.attachments.inputPartsForTurn(input.session.id, input.context?.attachments);
      const contextAttachments = await this.deps.attachments.contextAttachmentsForTurn(
        input.session.id,
        input.context?.attachments
      );
      const messageContext = messageContextFromTurnContext(input.context, contextAttachments);
      const acknowledgements = [humanEditSummary?.acknowledge, renderFeedback?.acknowledge, childReports?.acknowledge]
        .filter((value): value is () => void => value !== undefined);
      return {
        prompt,
        inputParts,
        ...(messageContext ? { messageContext } : {}),
        ...(acknowledgements.length > 0
          ? {
              acknowledgePromptContext: () => {
                for (const acknowledge of acknowledgements) acknowledge();
              }
            }
          : {})
      };
    } catch (error) {
      if (error instanceof WorkspaceExplorerError || error instanceof AgentAttachmentError) {
        throw new AgentTurnContextAssemblyError(error.message, error.statusCode);
      }
      throw error;
    }
  }
}

function messageContextFromTurnContext(
  context: AgentTurnContext | undefined,
  attachments: AgentSessionMessageContext["attachments"]
): AgentSessionMessageContext | undefined {
  const paths = context?.paths?.filter((path) => path.trim().length > 0);
  const messageContext: AgentSessionMessageContext = {};
  if (paths?.length) {
    messageContext.paths = [...new Set(paths)];
  }
  if (attachments?.length) {
    messageContext.attachments = attachments;
  }
  return messageContext.paths?.length || messageContext.attachments?.length
    ? messageContext
    : undefined;
}
