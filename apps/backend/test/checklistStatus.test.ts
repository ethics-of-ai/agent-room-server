import { describe, expect, it } from "vitest";
import { boundedTurnChecklist } from "../src/domain/turnChecklist";
import { MAX_PLAN_STEPS } from "../src/protocol/coding/events";
import { checklistStatus, type ChecklistStatusDialect } from "../src/runner/shared/checklistStatus";
import { checklistSteps } from "../src/runner/shared/checklistSteps";
import { mapCodexNotification } from "../src/runner/codex/notificationMapper";

describe("checklistStatus", () => {
  it.each<[ChecklistStatusDialect, unknown, string]>([
    ["codex", "pending", "pending"],
    ["codex", "inProgress", "in_progress"],
    ["codex", "completed", "completed"],
    ["codex", "in_progress", "pending"],
    ["cursor", "in_progress", "in_progress"],
    ["cursor", "TODO_STATUS_PENDING", "pending"],
    ["cursor", "TODO_STATUS_IN_PROGRESS", "in_progress"],
    ["cursor", "TODO_STATUS_COMPLETED", "completed"],
    ["cursor", "TODO_STATUS_CANCELLED", "pending"],
    ["deepseek", "completed", "completed"],
    ["acp", "in_progress", "in_progress"],
    ["claudeCode", "completed", "completed"],
    ["claudeCode", "deleted", "pending"],
    ["acp", undefined, "pending"],
    ["acp", 3, "pending"],
    ["acp", "toString", "pending"],
    ["acp", "__proto__", "pending"]
  ])("%s %j becomes %s", (dialect, raw, expected) => {
    expect(checklistStatus(dialect, raw)).toBe(expected);
  });
});

describe("checklistSteps", () => {
  it("reads the first text key that holds a string and drops entries with none", () => {
    const entries = [{ content: "Read", status: "in_progress" }, { step: "Write" }, { content: "" }, "bare", null, { other: "x" }];
    expect(checklistSteps("cursor", entries, ["content", "step"])).toEqual([
      { step: "Read", status: "in_progress" },
      { step: "Write", status: "pending" }
    ]);
  });

  it("keeps one step past the cap so storage can tell a truncated list", () => {
    const entries = Array.from({ length: MAX_PLAN_STEPS + 20 }, (_, index) => ({ step: `Step ${index}` }));
    expect(checklistSteps("codex", entries, ["step"])).toHaveLength(MAX_PLAN_STEPS + 1);
  });
});

describe("Codex turn checklist", () => {
  it("flags omitted steps when storing a native checklist", () => {
    const plan = Array.from({ length: 51 }, (_, i) => ({ step: String(i), status: "pending" }));
    const [event] = mapCodexNotification({ method: "turn/plan/updated", params: { threadId: "s", turnId: "t", plan } });
    if (event?.type !== "agent_activity" || event.activity.canonical?.kind !== "plan_updated") throw new Error("Missing checklist");
    const stored = boundedTurnChecklist(event.activity.canonical, "now");
    expect(stored.items).toHaveLength(50);
    expect(stored.truncated).toBe(true);
  });

  it("maps turn/plan/updated statuses and titles the activity as a checklist", () => {
    const [event] = mapCodexNotification({
      method: "turn/plan/updated",
      params: {
        threadId: "thread-1",
        turnId: "turn-1",
        plan: [
          { step: "Read", status: "completed" },
          { step: "Write", status: "inProgress" },
          { step: "Test", status: "pending" },
          { step: "Odd", status: "waiting" }
        ]
      }
    });
    expect(event).toMatchObject({
      type: "agent_activity",
      activity: {
        title: "Checklist updated",
        canonical: {
          kind: "plan_updated",
          steps: [
            { step: "Read", status: "completed" },
            { step: "Write", status: "in_progress" },
            { step: "Test", status: "pending" },
            { step: "Odd", status: "pending" }
          ]
        }
      }
    });
  });
});
