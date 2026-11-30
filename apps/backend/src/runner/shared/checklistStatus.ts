import type { CanonicalPlanStepStatus } from "../AgentRunner";

/**
 * Each runner's checklist status spellings, mapped to the canonical three.
 *
 * A table holds only spellings that runner's protocol types or recorded wire
 * fixtures show. Anything else, cancelled included, becomes `pending`: the
 * item was not done, and clients show an unfinished item on a settled turn as
 * left undone.
 */
const CHECKLIST_STATUS_SPELLINGS = {
  // Codex app-server `turn/plan/updated`: `TurnPlanStepStatus`.
  codex: { pending: "pending", inProgress: "in_progress", completed: "completed" },
  // Cursor `updateTodos` / `createPlan` args, in JSON and proto enum forms.
  cursor: {
    inProgress: "in_progress",
    pending: "pending",
    in_progress: "in_progress",
    completed: "completed",
    TODO_STATUS_PENDING: "pending",
    TODO_STATUS_IN_PROGRESS: "in_progress",
    TODO_STATUS_COMPLETED: "completed"
  },
  // DeepSeek Harness `todo/write`.
  deepseek: { pending: "pending", in_progress: "in_progress", completed: "completed" },
  // ACP `PlanEntryStatus`.
  acp: { pending: "pending", in_progress: "in_progress", completed: "completed" },
  // Claude Code: AgentRoom's `update_checklist`, `TodoWrite` and `TaskUpdate`.
  claudeCode: { pending: "pending", in_progress: "in_progress", completed: "completed" }
} as const satisfies Record<string, Record<string, CanonicalPlanStepStatus>>;

export type ChecklistStatusDialect = keyof typeof CHECKLIST_STATUS_SPELLINGS;

export function checklistStatus(dialect: ChecklistStatusDialect, raw: unknown): CanonicalPlanStepStatus {
  if (typeof raw !== "string") return "pending";
  const table: Readonly<Record<string, CanonicalPlanStepStatus>> = CHECKLIST_STATUS_SPELLINGS[dialect];
  return Object.hasOwn(table, raw) ? table[raw]! : "pending";
}
