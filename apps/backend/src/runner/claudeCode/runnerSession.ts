import type { AgentRunnerEvent } from "../AgentRunner";
import { AsyncEventQueue } from "../shared/AsyncEventQueue";
import type { ClaudeSessionTools } from "./agentTools";
import type { ClaudeCodeBackgroundTasks } from "./backgroundTasks";
import type { ClaudeCodeChecklist } from "./checklist";
import type { ClaudeCodeToolUseDisplay } from "./messageMapper";
import type { ClaudeCodeToolApps } from "./toolApps";
import type { ClaudeCodeQuery } from "./sdk";

export interface ClaudeCodeActiveTurn {
  runId: string;
  queue: AsyncEventQueue<AgentRunnerEvent>;
  finalEvent?: AgentRunnerEvent;
  completedByProtocol: boolean;
  /** The `uuid` the turn's prompt was sent with; the CLI echoes it on the turn's result. */
  sendUuid?: string;
  /** The agent started this turn itself, after background work finished. */
  agentStarted?: boolean;
}

export interface ClaudeCodeRunnerSession {
  key: string;
  query: ClaudeCodeQuery;
  input: AsyncEventQueue<unknown>;
  sdkSessionId?: string;
  model?: string;
  effort?: string;
  toolUses: Map<string, ClaudeCodeToolUseDisplay>;
  /** The main agent's turn checklist, read off its checklist tool calls. */
  checklist: ClaudeCodeChecklist;
  /** The AgentRoom MCP server attached at spawn: the checklist tool and the turn's catalog. */
  tools: ClaudeSessionTools;
  /** Reads MCP tool views; absent when artifacts are disabled. */
  toolApps?: ClaudeCodeToolApps;
  activeTurn?: ClaudeCodeActiveTurn;
  /** The run id of the latest turn this child took, a person's or the agent's own. */
  latestRunId?: string;
  // One SDK `result` message arrives per pushed user message, in order. Turns
  // queue here when their prompt is pushed so completions route to the turn
  // that owns them — an interrupted turn's trailing result must not close the
  // steering follow-up that replaced it as the active turn.
  turnsAwaitingResult: ClaudeCodeActiveTurn[];
  /** The child's live background tasks and the notifications not yet answered. */
  background: ClaudeCodeBackgroundTasks;
  /**
   * The agent is answering background work in a turn the service refused. Its
   * events are dropped until its result, and no second turn opens for it.
   */
  refusedAgentTurn?: boolean;
}

export function newActiveTurn(runId: string): ClaudeCodeActiveTurn {
  return { runId, queue: new AsyncEventQueue<AgentRunnerEvent>(), completedByProtocol: false };
}

export function pushTurnStarted(session: ClaudeCodeRunnerSession, turn: ClaudeCodeActiveTurn): void {
  const nativeSessionId = session.sdkSessionId;
  turn.queue.push({
    type: "agent_activity",
    activity: {
      kind: "claude_code_turn_started",
      title: "Turn started",
      content: nativeSessionId ? { session_id: nativeSessionId } : {},
      canonical: { kind: "turn_started" },
      runner: nativeSessionId ? { nativeSessionId } : {}
    }
  });
}

/** Ends `turn` on its session, unless a later turn has already taken its place. */
export function clearActiveTurn(session: ClaudeCodeRunnerSession, turn: ClaudeCodeActiveTurn): void {
  if (session.activeTurn !== turn) return;
  session.checklist.turnEnded();
  session.activeTurn = undefined;
}
