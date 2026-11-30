import { z } from "zod";
import { CANONICAL_PLAN_STEP_STATUSES, type CanonicalPlanStep } from "../runner/AgentRunner";
import { MAX_TEXT_LENGTH, clampText } from "../protocol/coding/clampText";
import { MAX_PLAN_STEPS } from "../protocol/coding/events";

/**
 * The last checklist a runner reported for one turn: its own native todo
 * list, the short horizon beside the thread plan. Stored on the turn so a
 * settled turn still shows what it worked through. The caps are the live
 * `coding_plan_updated` event's, so the stored text never differs from what
 * clients already saw.
 */
const agentTurnChecklistItemSchema = z.object({
  text: z.string().min(1).max(MAX_TEXT_LENGTH),
  status: z.enum(CANONICAL_PLAN_STEP_STATUSES)
});

export const agentTurnChecklistSchema = z.object({
  explanation: z.string().max(MAX_TEXT_LENGTH).nullable(),
  items: z.array(agentTurnChecklistItemSchema).max(MAX_PLAN_STEPS),
  /** The runner reported more items than the stored list holds. */
  truncated: z.boolean(),
  updatedAt: z.string().min(1)
});

export type AgentTurnChecklist = z.infer<typeof agentTurnChecklistSchema>;

/** Bound a runner's checklist for storage, with the live event's clamp. */
export function boundedTurnChecklist(
  canonical: { explanation?: string; steps: CanonicalPlanStep[] },
  updatedAt: string
): AgentTurnChecklist {
  const items = canonical.steps
    .map((step) => ({ text: clampText(step.step), status: step.status }))
    .filter((item) => item.text.length > 0);
  return {
    explanation: canonical.explanation ? clampText(canonical.explanation) : null,
    items: items.slice(0, MAX_PLAN_STEPS),
    truncated: items.length > MAX_PLAN_STEPS,
    updatedAt
  };
}
