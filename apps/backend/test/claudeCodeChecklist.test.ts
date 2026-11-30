import { describe, expect, it } from "vitest";
import type { AgentRunnerEvent, CanonicalPlanStep } from "../src/runner/AgentRunner";
import { ClaudeCodeChecklist } from "../src/runner/claudeCode/checklist";
import { mapClaudeCodeMessage } from "../src/runner/claudeCode/messageMapper";

// Shapes recorded from CLI 2.1.296 (SDK 0.3.296) with
// CLAUDE_CODE_ENABLE_TODO_TOOLS=1; see the horizons plan, stage 0.
const session = "53c834ed-cb5b-41ba-93d8-f392f9cebd04";

function toolUse(id: string, name: string, input: Record<string, unknown>, parent: string | null = null) {
  return {
    type: "assistant",
    message: { model: "claude-sonnet-5-5", role: "assistant", content: [{ type: "tool_use", id, name, input, caller: { type: "direct" } }] },
    parent_tool_use_id: parent,
    session_id: session
  };
}

function toolResult(id: string, text: string, structured: unknown, parent: string | null = null) {
  return {
    type: "user",
    message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: text }] },
    parent_tool_use_id: parent,
    session_id: session,
    tool_use_result: structured
  };
}

const create = (id: string, taskId: string, subject: string, parent: string | null = null) => [
  toolUse(id, "TaskCreate", { subject, description: `Do ${subject}` }, parent),
  toolResult(id, `Task #${taskId} created successfully: ${subject}`, { task: { id: taskId, subject } }, parent)
];

const update = (id: string, taskId: string, input: Record<string, unknown>, parent: string | null = null) => [
  toolUse(id, "TaskUpdate", { taskId, ...input }, parent),
  toolResult(id, `Updated task #${taskId}`, { success: true, taskId, updatedFields: Object.keys(input) }, parent)
];

const result = { type: "result", subtype: "success", is_error: false, result: "done", session_id: session };

function feed(checklist: ClaudeCodeChecklist, messages: unknown[]): AgentRunnerEvent[] {
  return messages.flatMap((message) => checklist.observe(message));
}

function lastSteps(events: AgentRunnerEvent[]): CanonicalPlanStep[] | undefined {
  const plans = events.flatMap((event) =>
    event.type === "agent_activity" && event.activity.canonical?.kind === "plan_updated" ? [event.activity.canonical.steps] : []
  );
  return plans.at(-1);
}

describe("ClaudeCodeChecklist", () => {
  it("maps each update_checklist call to the whole checklist", () => {
    const checklist = new ClaudeCodeChecklist();
    const call = (id: string, steps: unknown[]) => toolUse(id, "mcp__agentroom__update_checklist", { steps });
    const first = feed(checklist, [call("toolu_1", [{ step: "Read", status: "in_progress" }, { step: "Write", status: "pending" }])]);
    expect(lastSteps(first)).toEqual([{ step: "Read", status: "in_progress" }, { step: "Write", status: "pending" }]);
    expect(first[0]).toMatchObject({ activity: { kind: "claude_code_checklist_updated", runner: { nativeSessionId: session } } });

    // An unknown status reads as pending, a step with no text is dropped, and
    // the tool's own result adds nothing.
    const second = feed(checklist, [
      call("toolu_2", [{ step: "Read", status: "completed" }, { step: "Write", status: "blocked" }, { step: "", status: "pending" }, "junk"]),
      toolResult("toolu_2", "Checklist updated.", undefined)
    ]);
    expect(second).toHaveLength(1);
    expect(lastSteps(second)).toEqual([{ step: "Read", status: "completed" }, { step: "Write", status: "pending" }]);
  });

  it("leaves the checklist alone when a call has no steps array, and clears it for an empty one", () => {
    const checklist = new ClaudeCodeChecklist();
    const name = "mcp__agentroom__update_checklist";
    expect(feed(checklist, [
      toolUse("toolu_1", name, {}),
      toolUse("toolu_2", name, { todos: [{ content: "Read", status: "pending" }] }),
      toolUse("toolu_3", name, { steps: "Read, then write" })
    ])).toEqual([]);
    expect(lastSteps(feed(checklist, [toolUse("toolu_4", name, { steps: [] })]))).toEqual([]);
  });

  it("ignores a subagent's update_checklist call and another server's tool of that name", () => {
    const checklist = new ClaudeCodeChecklist();
    const steps = [{ step: "Theirs", status: "pending" }];
    expect(feed(checklist, [
      toolUse("toolu_1", "mcp__agentroom__update_checklist", { steps }, "toolu_agent"),
      toolUse("toolu_2", "mcp__other__update_checklist", { steps }),
      toolUse("toolu_3", "update_checklist", { steps })
    ])).toEqual([]);
  });

  it("builds the checklist from TaskCreate results and TaskUpdate calls", () => {
    const checklist = new ClaudeCodeChecklist();
    const events = feed(checklist, [
      ...create("toolu_1", "1", "Create a.txt"),
      ...create("toolu_2", "2", "Create b.txt"),
      ...update("toolu_3", "1", { status: "in_progress" }),
      ...update("toolu_4", "1", { status: "completed" })
    ]);

    expect(events).toHaveLength(4);
    expect(events[0]).toMatchObject({
      type: "agent_activity",
      activity: {
        kind: "claude_code_checklist_updated",
        title: "Checklist updated",
        content: { count: 1 },
        runner: { nativeSessionId: session }
      }
    });
    expect(lastSteps(events)).toEqual([
      { step: "Create a.txt", status: "completed" },
      { step: "Create b.txt", status: "pending" }
    ]);
  });

  it("renames on a subject update, removes on deleted, and ignores unknown ids and failures", () => {
    const checklist = new ClaudeCodeChecklist();
    feed(checklist, [...create("toolu_1", "1", "One"), ...create("toolu_2", "2", "Two")]);
    const events = feed(checklist, [
      ...update("toolu_3", "1", { subject: "First" }),
      ...update("toolu_4", "2", { status: "deleted" }),
      ...update("toolu_5", "9", { status: "completed" }),
      toolUse("toolu_6", "TaskUpdate", { taskId: "1", status: "completed" }),
      toolResult("toolu_6", "Task not found", { success: false, taskId: "1", updatedFields: [], error: "nope" })
    ]);

    expect(events).toHaveLength(2);
    expect(lastSteps(events)).toEqual([{ step: "First", status: "pending" }]);
  });

  it("emits nothing for a create whose result carries no id or reports an error", () => {
    const checklist = new ClaudeCodeChecklist();
    const events = feed(checklist, [
      toolUse("toolu_1", "TaskCreate", { subject: "One", description: "x" }),
      toolResult("toolu_1", "Task #1 created successfully: One", undefined),
      toolUse("toolu_2", "TaskCreate", { subject: "Two", description: "x" }),
      { ...toolResult("toolu_2", "boom", { task: { id: "2", subject: "Two" } }), message: { role: "user", content: [{ tool_use_id: "toolu_2", type: "tool_result", content: "boom", is_error: true }] } }
    ]);
    expect(events).toEqual([]);
  });

  it("never lets a subagent's task calls change the main checklist", () => {
    const checklist = new ClaudeCodeChecklist();
    feed(checklist, create("toolu_1", "1", "Main step"));
    const events = feed(checklist, [
      ...create("toolu_sub_1", "2", "Subagent step", "toolu_agent"),
      ...update("toolu_sub_2", "1", { status: "completed" }, "toolu_agent"),
      toolUse("toolu_sub_3", "TodoWrite", { todos: [{ content: "Sub todo", status: "pending", activeForm: "Doing" }] }, "toolu_agent")
    ]);
    expect(events).toEqual([]);
    expect(lastSteps(feed(checklist, update("toolu_2", "1", { status: "in_progress" })))).toEqual([
      { step: "Main step", status: "in_progress" }
    ]);
  });

  it("carries only unfinished tasks into the next turn", () => {
    const checklist = new ClaudeCodeChecklist();
    feed(checklist, [
      ...create("toolu_1", "1", "Done step"),
      ...create("toolu_2", "2", "Open step"),
      ...update("toolu_3", "1", { status: "completed" })
    ]);
    checklist.turnEnded();
    // A subagent's result is not the turn's end.
    feed(checklist, [{ ...result, parent_tool_use_id: "toolu_agent" }]);
    const events = feed(checklist, create("toolu_4", "5", "Next turn step"));
    expect(lastSteps(events)).toEqual([
      { step: "Open step", status: "pending" },
      { step: "Next turn step", status: "pending" }
    ]);
  });

  it("drops a call whose result arrives after its turn ended", () => {
    const checklist = new ClaudeCodeChecklist();
    feed(checklist, [toolUse("toolu_1", "TaskCreate", { subject: "Late", description: "x" })]);
    checklist.turnEnded();
    expect(feed(checklist, [toolResult("toolu_1", "Task #1 created", { task: { id: "1", subject: "Late" } })])).toEqual([]);
  });

  it.each([
    ["mcp__agentroom__update_checklist", "steps", "step"],
    ["TodoWrite", "todos", "content"]
  ])("counts every valid item in a %s snapshot", (tool, listKey, textKey) => {
    const items = Array.from({ length: 70 }, (_, index) => ({ [textKey]: `Step ${index}` }));
    const events = feed(new ClaudeCodeChecklist(), [toolUse("call", tool, { [listKey]: [...items, {}] })]);
    expect(events[0]).toMatchObject({ activity: { content: { count: 70 } } });
    expect(lastSteps(events)).toHaveLength(51);
  });

  it("bounds the native task projection and retains tasks outside it for later updates", () => {
    const checklist = new ClaudeCodeChecklist();
    for (let id = 1; id <= 60; id++) {
      feed(checklist, create(`create-${id}`, String(id), `Step ${id}`));
    }
    const changed = feed(checklist, update("update-52", "52", { status: "completed" }));
    expect(changed[0]).toMatchObject({ activity: { content: { count: 60 } } });
    expect(lastSteps(changed)).toHaveLength(51);
    expect(lastSteps(changed)?.at(-1)?.step).toBe("Step 51");

    const deleted = feed(checklist, update("delete-1", "1", { status: "deleted" }));
    expect(deleted[0]).toMatchObject({ activity: { content: { count: 59 } } });
    expect(lastSteps(deleted)).toHaveLength(51);
    expect(lastSteps(deleted)?.at(-1)).toEqual({ step: "Step 52", status: "completed" });
  });

  it("maps an older CLI's TodoWrite snapshot directly", () => {
    const checklist = new ClaudeCodeChecklist();
    const events = feed(checklist, [
      toolUse("toolu_1", "TodoWrite", {
        todos: [
          { content: "Read", status: "completed", activeForm: "Reading" },
          { content: "Write", status: "in_progress", activeForm: "Writing" },
          { content: "", status: "pending", activeForm: "" }
        ]
      })
    ]);
    expect(lastSteps(events)).toEqual([
      { step: "Read", status: "completed" },
      { step: "Write", status: "in_progress" }
    ]);
  });
});

describe("Claude Code checklist tool rows", () => {
  it.each(["mcp__agentroom__update_checklist", "TodoWrite", "TaskCreate", "TaskUpdate"])("titles %s as a checklist update", (name) => {
    const [event] = mapClaudeCodeMessage(toolUse("toolu_1", name, {}), new Map());
    expect(event).toMatchObject({ activity: { kind: "claude_code_tool_started", title: "Update checklist" } });
  });
});
