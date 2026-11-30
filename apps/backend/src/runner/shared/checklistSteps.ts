import { MAX_PLAN_STEPS } from "../../protocol/coding/events";
import type { CanonicalPlanStep } from "../AgentRunner";
import { checklistStatus, type ChecklistStatusDialect } from "./checklistStatus";
import { objectValue, stringValue } from "./jsonValues";

/** The activity title every runner gives a `plan_updated` checklist. */
export const CHECKLIST_UPDATED_TITLE = "Checklist updated";
/** The tool-call title for a runner's own checklist tool. */
export const UPDATE_CHECKLIST_TOOL_TITLE = "Update checklist";

export interface CountedChecklist {
  steps: CanonicalPlanStep[];
  count: number;
}

/** Keep one extra valid step so storage can distinguish an exact fit from a truncated list. */
export function checklistSteps(
  dialect: ChecklistStatusDialect,
  entries: Iterable<unknown>,
  textKeys: readonly string[]
): CanonicalPlanStep[] {
  return readChecklist(dialect, entries, textKeys, false).steps;
}

/** Activity counts every valid entry, including those past the stored and wire limits. */
export function countedChecklistSteps(
  dialect: ChecklistStatusDialect,
  entries: Iterable<unknown>,
  textKeys: readonly string[]
): CountedChecklist {
  return readChecklist(dialect, entries, textKeys, true);
}

function readChecklist(
  dialect: ChecklistStatusDialect,
  entries: Iterable<unknown>,
  textKeys: readonly string[],
  countAll: boolean
): CountedChecklist {
  const steps: CanonicalPlanStep[] = [];
  let count = 0;
  for (const entry of entries) {
    const object = objectValue(entry);
    const step = textKeys.map((key) => stringValue(object?.[key])).find((text) => text !== undefined);
    if (!step) continue;
    count++;
    if (steps.length <= MAX_PLAN_STEPS) {
      steps.push({ step, status: checklistStatus(dialect, object?.status) });
      if (!countAll && steps.length > MAX_PLAN_STEPS) break;
    }
  }
  return { steps, count };
}
