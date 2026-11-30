import type { AgentToolHandler } from "../agentTools/dispatch";
import type { AgentSession, ServiceConfig } from "../domain/models";
import { runnerAdvertisedToolIds } from "../runner/shared/agentToolSets";
import { SUGGESTION_TOOL_ID, SUGGESTION_TOOL_INSTRUCTION, suggestionToolHandlers } from "./suggestionTool";
import type { TurnSuggestionService } from "./TurnSuggestionService";

/**
 * The suggestion tool inside an agent session: whether a session's turn may
 * advertise it, the handler the session's tool composer binds per turn, and
 * the standing instruction. The service stays the owner of state.
 */
export class SuggestionTurnTools {
  constructor(
    private readonly suggestions: TurnSuggestionService,
    private readonly runnerConfig?: ServiceConfig
  ) {}

  /**
   * The suggestion tool's id when this session's turn may offer it, else
   * nothing. The managed switch lives here because a session family never
   * advertises a gated definition. A child thread gets no suggestion. A thread
   * that started without the tool never gains it, so its turns carry no
   * missing-tool notice.
   */
  advertised(session: Pick<AgentSession, "runnerKind" | "parent" | "runner" | "threadAgentToolIds">): string[] {
    if (this.runnerConfig?.turnSuggestionsEnabled === false || session.parent !== undefined) return [];
    const startsThread = session.runner?.nativeSessionId === undefined;
    if (!startsThread && !session.threadAgentToolIds?.includes(SUGGESTION_TOOL_ID)) return [];
    return runnerAdvertisedToolIds(session.runnerKind, [SUGGESTION_TOOL_ID], this.runnerConfig);
  }

  /** The suggestion handler for one turn; the session's tool composer binds it. */
  handlers(sessionId: string): Record<string, AgentToolHandler> {
    return suggestionToolHandlers(this.suggestions, sessionId);
  }

  get instruction(): string {
    return SUGGESTION_TOOL_INSTRUCTION;
  }
}
