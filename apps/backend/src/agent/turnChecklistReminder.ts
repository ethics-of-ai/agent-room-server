import type { ServiceConfig } from "../domain/models";
import type { RunnerDescriptor } from "../runner/registry";

/**
 * Sent with every turn, including turns where the runner has no AgentRoom plan
 * tools. "Not as a list in your reply" is there because Codex, told only to keep
 * a checklist, once wrote one as markdown instead of calling its tool.
 */
export const TURN_CHECKLIST_INSTRUCTION =
  "Before you start, decide whether this turn's work has two or more distinct steps. " +
  "If it does and you have a built-in checklist or todo tool, record the steps with that tool before you start, " +
  "not as a list in your reply. Reuse any unfinished items that still apply, " +
  "and mark each one in progress and then complete as you work. " +
  "For a direct answer or a single action, proceed directly.";

/** The reminder, followed by a sentence naming the runner's checklist tool when its descriptor knows one for this config. */
export function turnChecklistReminder(descriptor: RunnerDescriptor, config: ServiceConfig | undefined): string {
  const toolName = config ? descriptor.checklistToolName?.(config) : undefined;
  return toolName ? `${TURN_CHECKLIST_INSTRUCTION} Use ${toolName} for the checklist.` : TURN_CHECKLIST_INSTRUCTION;
}
