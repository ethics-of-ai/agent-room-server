import { describe, expect, it } from "vitest";
import { boundedTurnChecklist } from "../src/domain/turnChecklist";
import { boundedRunnerActivity } from "../src/protocol/coding/events";
import type { AgentRunnerEvent, RunnerMetadata } from "../src/runner/AgentRunner";
import {
  createCursorTurnState,
  mapCursorDelta,
  mapCursorMessage
} from "../src/runner/cursor/messageMapper";

const base: RunnerMetadata = { nativeSessionId: "agent-1", model: "composer-2.5" };
const ctx = () => ({ runId: "run-1", base, state: createCursorTurnState() });

const canonicalKinds = (events: AgentRunnerEvent[]): (string | undefined)[] =>
  events.map((event) => (event.type === "agent_activity" ? event.activity.canonical?.kind : event.type));

describe("Cursor message mapper", () => {
  it("maps assistant text to an update and thinking to reasoning", () => {
    const assistant = mapCursorMessage(
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Hello" }] } },
      ctx()
    );
    expect(assistant).toEqual([{ type: "agent_update", message: "Hello", runner: { ...base, nativeTurnId: "run-1" } }]);

    const thinking = mapCursorMessage({ type: "thinking", text: "pondering" }, ctx());
    expect(canonicalKinds(thinking)).toEqual(["reasoning"]);
    // The empty fragment that only carries the duration closes the block silently.
    expect(mapCursorMessage({ type: "thinking", text: "", thinking_duration_ms: 5 }, ctx())).toEqual([]);
  });

  it("does not map assistant tool_use blocks (the discrete tool_call carries them)", () => {
    const events = mapCursorMessage(
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "shell", input: {} }] } },
      ctx()
    );
    expect(events).toEqual([]);
  });

  it("maps the tool_call lifecycle with its call id", () => {
    const running = mapCursorMessage(
      { type: "tool_call", call_id: "call-9", name: "shell", status: "running", args: { command: "ls" } },
      ctx()
    );
    expect(canonicalKinds(running)).toEqual(["tool_started"]);
    expect(running[0]).toMatchObject({
      activity: { canonical: { kind: "tool_started", toolId: "call-9" }, runner: { nativeItemId: "call-9" } }
    });

    const completed = mapCursorMessage(
      { type: "tool_call", call_id: "call-9", name: "shell", status: "completed", result: "ok" },
      ctx()
    );
    expect(completed[0]).toMatchObject({ activity: { canonical: { kind: "tool_completed", toolId: "call-9" } } });

    const errored = mapCursorMessage(
      { type: "tool_call", call_id: "call-9", name: "shell", status: "error", result: "boom", truncated: { result: true } },
      ctx()
    );
    expect(errored[0]).toMatchObject({ activity: { title: "Tool failed", content: { isError: true } } });
  });

  it("renders updateTodos as a plan alongside the tool call", () => {
    const events = mapCursorMessage(
      {
        type: "tool_call",
        call_id: "call-plan",
        name: "updateTodos",
        status: "running",
        args: { todos: [{ content: "Ship it", status: "in_progress" }] }
      },
      ctx()
    );
    expect(canonicalKinds(events)).toEqual(["tool_started", "plan_updated"]);
    const plan = events[1];
    if (plan.type !== "agent_activity" || plan.activity.canonical?.kind !== "plan_updated") throw new Error("no plan");
    expect(plan.activity.canonical.steps).toEqual([{ step: "Ship it", status: "in_progress" }]);
  });

  it("reports every valid todo in activity even when the checklist is truncated", () => {
    const todos = Array.from({ length: 70 }, (_, index) => `Step ${index}`);
    const events = mapCursorMessage({
      type: "tool_call", name: "updateTodos", status: "running", args: { todos: ["", ...todos, {}] }
    }, ctx());
    const plan = events[1];
    if (plan.type !== "agent_activity" || plan.activity.canonical?.kind !== "plan_updated") throw new Error("no plan");
    expect(plan.activity.content.count).toBe(70);
    expect(plan.activity.canonical.steps).toHaveLength(51);
    expect(plan.activity.canonical.steps.at(-1)?.step).toBe("Step 50");
    const published = boundedRunnerActivity(plan.activity, "cursor");
    expect(published.content.count).toBe(70);
    if (published.canonical?.kind !== "plan_updated") throw new Error("missing published checklist");
    expect(published.canonical.steps).toHaveLength(50);
    const stored = boundedTurnChecklist(plan.activity.canonical, "now");
    expect(stored.items).toHaveLength(50);
    expect(stored.truncated).toBe(true);
  });

  it("maps Cursor's todo status spellings onto the three checklist statuses", () => {
    const events = mapCursorMessage(
      {
        type: "tool_call",
        call_id: "call-plan",
        name: "updateTodos",
        status: "running",
        args: {
          todos: [
            { content: "Read", status: "TODO_STATUS_COMPLETED" },
            { content: "Write", status: "inProgress" },
            { content: "Drop", status: "cancelled" },
            { content: "Test" }
          ]
        }
      },
      ctx()
    );
    expect(events[0]).toMatchObject({ activity: { title: "Update checklist" } });
    expect(events[1]).toMatchObject({
      activity: {
        title: "Checklist updated",
        canonical: {
          steps: [
            { step: "Read", status: "completed" },
            { step: "Write", status: "in_progress" },
            { step: "Drop", status: "pending" },
            { step: "Test", status: "pending" }
          ]
        }
      }
    });
  });

  it("distinguishes an explicit empty checklist from missing tool arguments", () => {
    const call = { type: "tool_call", name: "updateTodos", status: "running" };
    expect(canonicalKinds(mapCursorMessage(call, ctx()))).toEqual(["tool_started"]);
    expect(mapCursorMessage({ ...call, args: { todos: [] } }, ctx())[1]).toMatchObject({
      activity: { canonical: { kind: "plan_updated", steps: [] } }
    });
  });

  it("never renders the clarifying-question custom tool as a generic tool call", () => {
    const events = mapCursorMessage(
      {
        type: "tool_call",
        call_id: "call-q",
        name: "mcp",
        status: "running",
        args: { providerIdentifier: "custom-user-tools", toolName: "ask_user_question", args: {} }
      },
      ctx()
    );
    expect(events).toEqual([]);
  });

  it("accumulates usage and reports this request's occupancy", () => {
    const state = createCursorTurnState();
    const first = mapCursorMessage(
      { type: "usage", usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 4, reasoningTokens: 1 } },
      { runId: "run-1", base, state }
    );
    const second = mapCursorMessage(
      { type: "usage", usage: { inputTokens: 5, outputTokens: 3 } },
      { runId: "run-1", base, state }
    );
    expect(first[0]).toMatchObject({ type: "token_usage_updated", inputTokens: 10, outputTokens: 2, cachedInputTokens: 4, reasoningOutputTokens: 1, contextWindowUsedTokens: 12 });
    expect(second[0]).toMatchObject({ type: "token_usage_updated", inputTokens: 15, outputTokens: 5, contextWindowUsedTokens: 8 });
  });

  it("gives status, request, and user messages no canonical reading", () => {
    for (const message of [
      { type: "status", status: "FINISHED" },
      { type: "request", request_id: "r1" },
      { type: "user", message: { role: "user", content: [] } },
      { type: "system", subtype: "init", agent_id: "agent-1" }
    ]) {
      expect(mapCursorMessage(message, ctx())).toEqual([]);
    }
    // `task` is the conversation summary rather than a sub-agent, and it is the
    // one compaction state this SDK lets through — see contextCompaction.test.ts.
  });

  it("forwards only the shell-output delta as tool output", () => {
    const shell = mapCursorDelta(
      { type: "shell-output-delta", callId: "call-9", event: { case: "stdout", value: { data: "line 1\n" } } },
      { base }
    );
    expect(shell[0]).toMatchObject({
      activity: { content: { stream: "stdout" }, canonical: { kind: "tool_output", toolId: "call-9", delta: "line 1" } }
    });
    expect(mapCursorDelta({ type: "text-delta", text: "hi" }, { base })).toEqual([]);
  });
});
