/**
 * Claude Code's turn checklist tool.
 *
 * The CLI defers its own task tools behind `ToolSearch`, and the SDK can keep
 * only an MCP tool out of deferral. So the adapter lists this one on the
 * `agentroom` MCP server with `_meta["anthropic/alwaysLoad"]`, which puts it in
 * the model's tool list from the first request, as `thread/start` does for
 * Codex's `update_plan`.
 *
 * It belongs to this adapter and not to the shared agent-tool catalog: every
 * runner reports its checklist through its own channel, and this is Claude
 * Code's. The call needs no turn binding. `checklist.ts` reads the checklist
 * off the `tool_use` block on the stream, and the handler only acknowledges.
 */

import { MAX_PLAN_STEPS } from "../../protocol/coding/events";
import { CANONICAL_PLAN_STEP_STATUSES } from "../AgentRunner";
import { objectValue } from "../shared/jsonValues";

export const CLAUDE_CODE_CHECKLIST_TOOL_NAME = "update_checklist";

/** What the model reads back; the checklist itself was taken from the call's input. */
export const CLAUDE_CODE_CHECKLIST_TOOL_RESULT = "Checklist updated. Keep it current as you work.";

/** What the model reads back when the call carried no `steps` array, so it can send the list again. */
export const CLAUDE_CODE_CHECKLIST_TOOL_REJECTION =
  "The checklist was not updated: steps must be an array of { step, status } objects. Send the whole checklist again.";

/**
 * The handler and stream reader accept the same steps array. An empty array
 * clears the checklist. The stream reader normalizes individual entries.
 */
export function claudeCodeChecklistEntries(input: unknown): unknown[] | undefined {
  const steps = objectValue(input)?.steps;
  return Array.isArray(steps) ? steps : undefined;
}

/**
 * The `tools/list` entry. The description is the standing instruction: it sits
 * in the cached prefix, so the per-turn reminder only has to name the tool.
 */
export const CLAUDE_CODE_CHECKLIST_TOOL_SPEC = {
  name: CLAUDE_CODE_CHECKLIST_TOOL_NAME,
  description:
    "Record and update the checklist for the current turn. The person watches it to follow your progress. " +
    "Call it before you start any turn whose work has two or more distinct steps, and keep the steps here, not as a list in your reply. " +
    "Send the whole checklist every time: each call replaces the previous one. " +
    "Mark a step in_progress when you start it and completed as soon as it is done, with one step in_progress at a time. " +
    "Skip it for a direct answer or a single action.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        description: "Every step of the checklist, in order.",
        maxItems: MAX_PLAN_STEPS,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["step", "status"],
          properties: {
            step: { type: "string", minLength: 1, maxLength: 200, description: "A short imperative phrase." },
            status: { type: "string", enum: CANONICAL_PLAN_STEP_STATUSES }
          }
        }
      }
    }
  },
  _meta: { "anthropic/alwaysLoad": true }
} as const;
