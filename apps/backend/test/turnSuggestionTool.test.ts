import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { agentToolByLogicalId, allAgentTools } from "../src/agentTools/catalog";
import { advertisedAgentTools } from "../src/agentTools/dispatch";
import { QUESTIONS_ASK_LOGICAL_ID } from "../src/agentTools/questionAsk";
import { CHILD_TOOL_IDS } from "../src/domain/childThreads";
import type { AgentSession } from "../src/domain/models";
import { EventBus } from "../src/events/EventBus";
import type { AgentRoomEvent } from "../src/events/eventTypes";
import { PLAN_TOOL_IDS } from "../src/plans/planTools";
import type { AgentRunner, AgentRunnerInput, AgentRunnerToolSet } from "../src/runner/AgentRunner";
import { agentStartParamsSchema } from "../src/runner/cursor/protocol";
import { AGENTROOM_TOOLS_MAX_FRAME_BYTES, encodeToolMessage } from "../src/runner/deepseek/cordis/protocol";
import { registerExternalRunnerDescriptors, type RunnerDescriptor } from "../src/runner/registry";
import { buildServer } from "../src/server";
import { SKETCH_TOOL_IDS } from "../src/sketch/agent/sketchToolContract";
import {
  SUGGESTION_RECORDED_RESULT,
  SUGGESTION_TOOL_ID,
  SUGGESTION_TOOL_INSTRUCTION,
  SUGGESTION_UNAVAILABLE_RESULT,
  suggestionToolDefinition,
  suggestionToolHandlers
} from "../src/suggestions/suggestionTool";
import { SuggestionTurnTools } from "../src/suggestions/suggestionTurnTools";
import { TurnSuggestionService } from "../src/suggestions/TurnSuggestionService";
import { TURN_SUGGESTION_LIMITS, turnSuggestionInputSchema } from "../src/suggestions/turnSuggestionModel";
import { config, registerWorkspaceOffline, waitForSessionWhere } from "./support/agentSessionHarness";

/**
 * Step 2 of docs/plans/TURN_SUGGESTIONS_PLAN.md: the catalog definition, the
 * rules for which session may advertise it, and the tool driven through a
 * bound tool set exactly as an adapter would drive it.
 */

const FIXTURE = "suggestion_fixture";
const NAME = "suggest_next_step";
const card = { question: "Run the tests?", options: [{ label: "Run them", message: "Run the full test suite." }] };

function fixtureDescriptor(overrides: Partial<RunnerDescriptor> = {}): RunnerDescriptor {
  return {
    id: FIXTURE,
    displayName: "Suggestion fixture",
    promptDelivery: "turn",
    turnDiffSource: "runner",
    clarifyingQuestions: { mode: "none" },
    workspaceSkills: { mode: "none" },
    agentTools: { mode: "custom_tools", capabilities: ["suggestions"] },
    skillSourceDirs: [],
    skillInvocationPrefix: "/",
    settingsKeyPrefix: "suggestionFixture",
    settings: [],
    restoreStrategy: "native_resume",
    isConfigured: () => true,
    ...overrides
  };
}

type Step = { run?: (input: AgentRunnerInput) => Promise<void>; end?: "run_failed" };

/** Runs one queued step per turn and records what each turn received. */
function scriptedRunner(steps: Step[]): AgentRunner & { inputs: AgentRunnerInput[] } {
  const inputs: AgentRunnerInput[] = [];
  return {
    inputs,
    async getCapabilities() {
      return { runnerKind: FIXTURE, settings: { models: [], defaultSettings: {} } };
    },
    validateInputParts() {},
    async *run(input) {
      inputs.push(input);
      const step = steps.shift();
      await step?.run?.(input);
      if (step?.end === "run_failed") yield { type: "run_failed", error: "scripted failure" };
      else yield { type: "run_succeeded", message: "done" };
    },
    async cancel() {}
  };
}

let callCount = 0;
function call(tools: AgentRunnerToolSet | undefined, args: unknown): Promise<string> {
  if (!tools) throw new Error("no tools were bound");
  return tools.binding.invoke({ callId: `call-${callCount++}`, name: NAME, arguments: args, signal: new AbortController().signal });
}

async function startServer(runner: AgentRunner, overrides: Parameters<typeof config>[0] = {}) {
  const serviceConfig = await config(overrides);
  const workspace = await registerWorkspaceOffline(serviceConfig);
  const server = await buildServer({ config: serviceConfig, runners: { [FIXTURE]: runner } });
  const events: AgentRoomEvent[] = [];
  server.eventBus.subscribe((event) => {
    if (event.type === "agent_suggestion_changed") events.push(event);
  });
  const created = await server.app.inject({ method: "POST", url: "/api/agent-sessions", payload: { workspaceId: workspace.id, runnerKind: FIXTURE } });
  const sessionId = created.json().session.id as string;
  const turn = async () => {
    const response = await server.app.inject({ method: "POST", url: `/api/agent-sessions/${sessionId}/turns`, payload: { message: "go" } });
    expect(response.statusCode).toBe(202);
    await waitForSessionWhere(server.app, sessionId, (session) => session?.status !== "running", "the turn to settle");
  };
  const read = async () => (await server.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}/suggestion` })).json().suggestion;
  return { server, events, sessionId, turn, read };
}

afterEach(() => registerExternalRunnerDescriptors([]));

describe("suggestion tool catalog", () => {
  it("registers one strict definition derived from the canonical schema", () => {
    expect(agentToolByLogicalId(SUGGESTION_TOOL_ID)).toBe(suggestionToolDefinition);
    expect(suggestionToolDefinition).toMatchObject({
      name: NAME, requiredCapability: "suggestions", outputSchema: { type: "string", maxLength: 400 },
      unavailableResult: SUGGESTION_UNAVAILABLE_RESULT
    });
    // A session family never advertises a gated definition; the switch lives in the family.
    expect(suggestionToolDefinition.gate).toBeUndefined();
    for (const result of [SUGGESTION_RECORDED_RESULT, SUGGESTION_UNAVAILABLE_RESULT]) expect(result.length).toBeLessThanOrEqual(400);
  });

  it("advertises the same fields and bounds the validator enforces", () => {
    const advertised = suggestionToolDefinition.inputSchema as any;
    const shape = (turnSuggestionInputSchema as any).innerType().shape as Record<string, z.ZodTypeAny>;
    expect(Object.keys(advertised.properties).sort()).toEqual(Object.keys(shape).sort());
    expect(advertised.required).toBeUndefined();
    expect(advertised.additionalProperties).toBe(false);
    expect(advertised.properties.question).toMatchObject({ type: "string", maxLength: TURN_SUGGESTION_LIMITS.questionChars });
    expect(advertised.properties.draft).toMatchObject({ type: "string", maxLength: TURN_SUGGESTION_LIMITS.draftChars });
    expect(advertised.properties.options).toMatchObject({ type: "array", minItems: 1, maxItems: TURN_SUGGESTION_LIMITS.maxOptions });
    const option = advertised.properties.options.items;
    expect(option).toMatchObject({ required: ["label", "message"], additionalProperties: false });
    expect(option.properties.label.maxLength).toBe(TURN_SUGGESTION_LIMITS.labelChars);
    expect(option.properties.message.maxLength).toBe(TURN_SUGGESTION_LIMITS.messageChars);
    for (const property of Object.values(advertised.properties) as Array<{ description?: string }>) expect(property.description).toBeTruthy();
    expect(turnSuggestionInputSchema.safeParse({ ...card, unexpected: true }).success).toBe(false);
  });

  it("fits every transport's catalog limits beside the question, plan, sketch and child tools", () => {
    const ids = [QUESTIONS_ASK_LOGICAL_ID, ...PLAN_TOOL_IDS, ...SKETCH_TOOL_IDS, ...CHILD_TOOL_IDS, SUGGESTION_TOOL_ID];
    // The whole catalog: a tool this list misses would escape the limit check.
    expect([...ids].sort()).toEqual(allAgentTools().map((tool) => tool.logicalId).sort());
    const catalog = advertisedAgentTools(ids);
    expect(catalog).toHaveLength(20);
    expect(agentStartParamsSchema.shape.tools.safeParse(catalog).success).toBe(true);
    const frame = encodeToolMessage({ version: 1, type: "catalog", catalog });
    expect(Buffer.byteLength(frame, "utf8")).toBeLessThan(AGENTROOM_TOOLS_MAX_FRAME_BYTES);
    for (const tool of catalog) expect(tool.name).toMatch(/^[a-zA-Z0-9_-]+$/);
  });

  it("tells the agent when to suggest and what a button does", () => {
    expect(SUGGESTION_TOOL_INSTRUCTION).toContain("call suggest_next_step once");
    expect(SUGGESTION_TOOL_INSTRUCTION).toContain("they see the full message before tapping");
    expect(SUGGESTION_TOOL_INSTRUCTION).toContain("Skip the tool when nothing is pending");
    expect(SUGGESTION_TOOL_INSTRUCTION).not.toMatch(/follow-up/i);
  });
});

describe("suggestion tool handler", () => {
  const live = { sessionKey: "s1", runId: "t1", callId: "c1", signal: new AbortController().signal, isLive: () => true };

  it("returns the contract's result strings and never throws on bad input", async () => {
    const service = new TurnSuggestionService({ eventBus: new EventBus(), enabled: () => true });
    const handler = suggestionToolHandlers(service, "s1")[SUGGESTION_TOOL_ID];
    expect(await handler(card, live)).toBe(SUGGESTION_RECORDED_RESULT);
    const label = "l".repeat(TURN_SUGGESTION_LIMITS.labelChars + 1);
    expect(await handler({ ...card, options: [{ label, message: "Go." }] }, live))
      .toBe(`Not recorded: label is longer than ${TURN_SUGGESTION_LIMITS.labelChars} characters.`);
    for (const bad of [null, undefined, "text", 7, [], { options: "no" }]) {
      expect(await handler(bad, live)).toMatch(/^Not recorded: .+\.$/);
    }
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toMatchObject(card);
  });

  it("reports unavailable for a dead turn and while the setting is off", async () => {
    const service = new TurnSuggestionService({ eventBus: new EventBus(), enabled: () => true });
    const handler = suggestionToolHandlers(service, "s1")[SUGGESTION_TOOL_ID];
    expect(await handler(card, { ...live, isLive: () => false })).toBe(SUGGESTION_UNAVAILABLE_RESULT);
    service.settle("s1", "t1", "succeeded");
    expect(service.read("s1")).toBeNull();

    const off = new TurnSuggestionService({ eventBus: new EventBus(), enabled: () => false });
    expect(await suggestionToolHandlers(off, "s1")[SUGGESTION_TOOL_ID](card, live)).toBe(SUGGESTION_UNAVAILABLE_RESULT);
  });
});

describe("suggestion tool advertisement", () => {
  const service = () => new TurnSuggestionService({ eventBus: new EventBus(), enabled: () => true });
  const session = (overrides: Partial<AgentSession> = {}) => ({ runnerKind: FIXTURE, ...overrides }) as AgentSession;

  it("offers the tool to a new top-level thread on a runner that declares the capability", async () => {
    registerExternalRunnerDescriptors([fixtureDescriptor()]);
    const tools = new SuggestionTurnTools(service(), await config());
    expect(tools.advertised(session())).toEqual([SUGGESTION_TOOL_ID]);
    expect(tools.instruction).toBe(SUGGESTION_TOOL_INSTRUCTION);
  });

  it("offers nothing to a child, a disabled setting, an old thread, or a runner without the capability", async () => {
    registerExternalRunnerDescriptors([fixtureDescriptor()]);
    const tools = new SuggestionTurnTools(service(), await config());
    expect(tools.advertised(session({ parent: { sessionId: "parent" } as AgentSession["parent"] }))).toEqual([]);
    const started = { nativeSessionId: "native-1" } as AgentSession["runner"];
    expect(tools.advertised(session({ runner: started }))).toEqual([]);
    expect(tools.advertised(session({ runner: started, threadAgentToolIds: ["plans.get"] }))).toEqual([]);
    expect(tools.advertised(session({ runner: started, threadAgentToolIds: [SUGGESTION_TOOL_ID] }))).toEqual([SUGGESTION_TOOL_ID]);
    expect(tools.advertised(session({ runnerKind: "unknown_runner" }))).toEqual([]);

    const off = new SuggestionTurnTools(service(), await config({ turnSuggestionsEnabled: false }));
    expect(off.advertised(session())).toEqual([]);

    registerExternalRunnerDescriptors([fixtureDescriptor({ agentTools: { mode: "custom_tools", capabilities: ["plans"] } })]);
    expect(tools.advertised(session())).toEqual([]);
    registerExternalRunnerDescriptors([fixtureDescriptor({ agentTools: { mode: "none" } })]);
    expect(tools.advertised(session())).toEqual([]);
  });

  it("is declared by every built-in runner with a tool transport", async () => {
    const tools = new SuggestionTurnTools(service(), await config({ codexRunnerProtocol: "jsonrpc" }));
    for (const runnerKind of ["codex", "claude_code", "deepseek", "cursor"]) {
      expect(tools.advertised(session({ runnerKind })), runnerKind).toEqual([SUGGESTION_TOOL_ID]);
    }
    // Codex exec has no tool channel.
    const exec = new SuggestionTurnTools(service(), await config({ codexRunnerProtocol: "exec" }));
    expect(exec.advertised(session({ runnerKind: "codex" }))).toEqual([]);
  });
});

describe("suggestion tool in agent sessions", () => {
  it("binds the tool on a new thread, records it on the thread, and publishes the suggestion when the turn succeeds", async () => {
    registerExternalRunnerDescriptors([fixtureDescriptor()]);
    const results: string[] = [];
    const runner = scriptedRunner([{
      run: async ({ tools }) => {
        results.push(await call(tools, { draft: "replaced by the next call" }));
        results.push(await call(tools, { ...card, options: [] }));
        results.push(await call(tools, card));
      }
    }]);
    const { server, events, sessionId, turn, read } = await startServer(runner);
    await turn();

    const input = runner.inputs[0];
    expect(input.tools?.binding.allowedNames).toEqual([NAME]);
    expect(input.tools?.catalog.map((entry) => entry.name)).toEqual([NAME]);
    expect(input.tools?.instructions).toBe(SUGGESTION_TOOL_INSTRUCTION);
    // Turn delivery: the standing instruction rides the prompt.
    expect(input.prompt).toContain(SUGGESTION_TOOL_INSTRUCTION);
    expect(server.agentSessions.getSession(sessionId)?.threadAgentToolIds).toEqual([SUGGESTION_TOOL_ID]);

    expect(results).toEqual([SUGGESTION_RECORDED_RESULT, "Not recorded: options is empty.", SUGGESTION_RECORDED_RESULT]);
    const suggestion = await read();
    expect(suggestion).toMatchObject({ sessionId, turnId: input.runId, source: "agent_tool", ...card });
    expect(suggestion).not.toHaveProperty("draft");
    expect(events.map((event) => event.payload)).toEqual([{ schemaVersion: 1, sessionId, suggestionId: suggestion.id }]);

    // The binding died with the turn: a late call records nothing.
    expect(await call(input.tools, { draft: "too late" })).toBe(SUGGESTION_UNAVAILABLE_RESULT);
    expect(await read()).toMatchObject({ id: suggestion.id });
    await server.app.close();
  });

  it("drops the suggestion of a failed turn", async () => {
    registerExternalRunnerDescriptors([fixtureDescriptor()]);
    const runner = scriptedRunner([{ run: async ({ tools }) => void (await call(tools, card)), end: "run_failed" }]);
    const { server, events, turn, read } = await startServer(runner);
    await turn();
    expect(await read()).toBeNull();
    expect(events).toHaveLength(0);
    await server.app.close();
  });

  it("binds no tool and sends no instruction while the setting is off", async () => {
    registerExternalRunnerDescriptors([fixtureDescriptor()]);
    const runner = scriptedRunner([{}]);
    const { server, sessionId, turn } = await startServer(runner, { turnSuggestionsEnabled: false });
    await turn();
    expect(runner.inputs[0].tools).toBeUndefined();
    expect(runner.inputs[0].prompt).not.toContain("suggest_next_step");
    expect(server.agentSessions.getSession(sessionId)?.threadAgentToolIds).toEqual([]);
    await server.app.close();
  });
});
