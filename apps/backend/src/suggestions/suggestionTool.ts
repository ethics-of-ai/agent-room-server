import { registerAgentTool, type AgentToolDefinition } from "../agentTools/catalog";
import type { AgentToolHandler } from "../agentTools/dispatch";
import { advertisedJsonSchema } from "../agentTools/jsonSchema";
import type { TurnSuggestionService } from "./TurnSuggestionService";
import { turnSuggestionInputSchema } from "./turnSuggestionModel";

/**
 * The catalog tool an agent calls to leave a next-step suggestion, the first
 * producer for `TurnSuggestionService`. Adapters translate the definition into
 * their native registration and never restate its schema, name, or instruction.
 */

export const SUGGESTION_TOOL_ID = "suggestions.next_step";

export const SUGGESTION_RECORDED_RESULT = "Suggestion recorded. The person sees it when this turn finishes.";

/** What a model reads when the call could not be dispatched, or the feature is off. */
export const SUGGESTION_UNAVAILABLE_RESULT = "Suggestions are unavailable for this turn. Continue without one.";

export const suggestionToolDefinition: AgentToolDefinition = {
  logicalId: SUGGESTION_TOOL_ID,
  name: "suggest_next_step",
  description:
    "Offer the person one next step, shown when this turn finishes. Give a short question with one or two buttons, a draft of a likely next message, or both. " +
    "Tapping a button sends its message as the person's next turn. Nothing is sent otherwise. Calling again replaces the earlier suggestion.",
  summary: "Offer a short follow-up question with quick-reply buttons or a composer draft when a turn finishes.",
  readOnly: false,
  inputSchema: advertisedJsonSchema(turnSuggestionInputSchema),
  outputSchema: { type: "string", maxLength: 400 },
  unavailableResult: SUGGESTION_UNAVAILABLE_RESULT,
  requiredCapability: "suggestions"
};

registerAgentTool(suggestionToolDefinition);

/** The one handler, a thin call into the session's suggestion service. It never throws on bad input. */
export function suggestionToolHandlers(
  suggestions: Pick<TurnSuggestionService, "setPending">,
  sessionId: string
): Record<string, AgentToolHandler> {
  return {
    [SUGGESTION_TOOL_ID]: async (input, turn) => {
      if (!turn.isLive()) return SUGGESTION_UNAVAILABLE_RESULT;
      const result = suggestions.setPending(sessionId, turn.runId, input);
      if (result.kind === "recorded") return SUGGESTION_RECORDED_RESULT;
      return result.kind === "refused" ? `Not recorded: ${result.reason}` : SUGGESTION_UNAVAILABLE_RESULT;
    }
  };
}

/** The standing suggestion instruction, delivered once per session or per turn by descriptor policy. */
export const SUGGESTION_TOOL_INSTRUCTION = [
  "When your turn ends on a decision or a next step that is the person's to choose, call suggest_next_step once, as the last thing you do before your final reply.",
  "Give a short question and one or two buttons. Each button's message is sent as the person's next message when they tap it, and they see the full message before tapping, so write it as they would say it.",
  "Use draft only for a likely next message that is not an answer to a question.",
  "Skip the tool when nothing is pending. Never use it to restate what you did, and never put a clarifying question you need answered now in it."
].join(" ");
