import type { ManagedSettingKey } from "../config/settingsStore";
import type { ChildThreadChange, ChildThreadInitiation } from "../domain/childThreads";
import type { AgentSession, LocalWorkspaceGitOperation, StatusSnapshot } from "../domain/models";
import type { CodingAgentEventType } from "../protocol/coding/events";

export type AgentRoomEventType =
  | "status_snapshot"
  | "runner_audit"
  | "agent_session_created"
  | "agent_session_deleted"
  | "agent_turn_started"
  | "agent_turn_token_usage_updated"
  | "agent_turn_update"
  | "agent_turn_activity"
  | "agent_turn_succeeded"
  | "agent_turn_failed"
  | "agent_turn_cancelled"
  | "agent_permission_resolved"
  | "agent_question_resolved"
  | "agent_plan_changed"
  | "agent_suggestion_changed"
  | "agent_background_tasks_changed"
  | "agent_tool_app_called"
  | "agent_child_changed"
  | "workspace_registered"
  | "workspace_removed"
  | "workspace_branch_changed"
  | "workspace_file_written"
  | "workspace_file_deleted"
  | "workspace_directory_created"
  | "workspace_directory_deleted"
  | "workspace_entry_renamed"
  | "workspace_entry_moved"
  | "workspace_entry_copied"
  | "workspace_files_changed"
  | "workspace_git_operation"
  | "config_reloaded"
  | "sketch_document_changed"
  | "terminal_session_started"
  | "terminal_session_closed"
  | CodingAgentEventType;

export interface AgentRoomEvent<TPayload = unknown> {
  id: string;
  type: AgentRoomEventType;
  at: string;
  payload: TPayload;
}

// Emitted for each tool call an MCP tool view asks for, once the call has run
// or the backend has refused it. It carries names, the outcome and a digest of
// the arguments, never the arguments, the result or the server's error text,
// since `/api/events` broadcasts to every connected client. `audit` repeats those
// fields because `FileAuditLogStore` keeps only `payload.audit`.
export interface AgentToolAppCalledPayload {
  sessionId: string;
  workspaceId: string;
  artifactId: string;
  serverName: string;
  toolName: string;
  outcome: "called" | "unavailable" | "unknown_tool" | "failed" | "result_too_large";
  durationMs: number;
  audit: {
    artifactId: string;
    serverName: string;
    toolName: string;
    outcome: AgentToolAppCalledPayload["outcome"];
    durationMs: number;
    argumentsSha256: string;
  };
}

// Emitted when a child thread is created, and in later batches landed, updated
// or closed. Ids and the change only: a child's title, task and transcript
// stay behind the authenticated reads. Status changes ride the ordinary turn
// events, which carry the child's own `sessionId`. `audit` repeats the fields
// because `FileAuditLogStore` keeps only `payload.audit`.
export interface AgentChildChangedPayload {
  parentSessionId: string;
  childSessionId: string;
  change: ChildThreadChange;
  /** Set on `created`. */
  initiation?: ChildThreadInitiation;
  audit: { parentSessionId: string; childSessionId: string; change: ChildThreadChange; initiation?: ChildThreadInitiation };
}

export interface StatusSnapshotPayload {
  snapshot: StatusSnapshot;
}

// Emitted when `PATCH /api/config` changes the backend-owned managed settings
// file. Sanitized like the terminal and Git
// payloads: it carries changed key **names** only, never values — a value here
// would put the operator's trust posture on the wire for every WS subscriber,
// and `GET /api/config` is the one place that reports values, with tier 3 kept
// out of it by construction. Everything managed applies on backend restart, so
// `requiresRestart` is a constant the clients render rather than a computation.
//
// `audit` duplicates the names deliberately: `FileAuditLogStore` keeps only
// `payload.audit` verbatim, and a durable entry that recorded nothing but
// "config changed at T" would lose the point of persisting this event at all —
// a remote flip of `terminalEnabled` should still be traceable tomorrow.
export interface ConfigReloadedPayload {
  /** Canonical version-2 addresses (`global.terminalEnabled`), names only. */
  changedKeys: ManagedSettingKey[];
  requiresRestart: true;
  audit: { changedKeys: ManagedSettingKey[] };
}

// Emitted when a registered workspace's checkout lands on a different branch.
// AgentRoom's own switches (the branch routes, a session create that names a
// branch) carry no `origin`. The HEAD watcher's carry `origin: "observed"`: the
// checkout moved outside AgentRoom, or an agent switched it during a turn. A
// detached HEAD omits `branch` and sets `detached`. Build it with
// `publishWorkspaceBranchChanged`.
export interface WorkspaceBranchChangedPayload {
  workspaceId: string;
  path: string;
  previousBranch?: string;
  branch?: string;
  detached?: true;
  origin?: "observed";
}

// `workspace_files_changed` is an invalidation: something a tree read or a Git
// status read could show changed in the workspace. It names no path, so clients
// re-read the tree and Git status through the authenticated routes.
export interface WorkspaceFilesChangedPayload {
  workspaceId: string;
  workspacePath: string;
}

export interface AgentSessionPayload {
  session: AgentSession;
}

// Emitted when a permission request a runner raised mid-turn is answered — by a
// person through the answer route, by the runner's configured policy, or by the
// bounded wait running out. It is the durable half of that decision, and it is
// sanitized in the direction that matters: what was *decided* is recorded (which
// option, on whose authority), never what was being asked for. The tool call an
// agent was about to run can carry anything at all, and a durable log is the
// wrong place for it; the live `coding_permission_requested` event is where a
// client gets what it needs to show the operator a choice.
export interface AgentPermissionResolvedPayload {
  sessionId: string;
  turnId: string;
  workspaceId: string;
  workspacePath: string;
  runnerKind: string;
  audit: {
    requestId?: string;
    optionId?: string;
    /** `human`, `policy`, or `timeout`. */
    decidedBy?: string;
    status?: string;
  };
}

// Emitted when a clarifying-question batch a runner raised mid-turn settles —
// answered by a person through the answer route, timed out, or cancelled with
// the turn. Sanitized the same way as the permission decision: which sets were
// answered and which option ids were chosen, on whose authority — never the
// free text a person typed, which is their own words and belongs in the thread
// (the backend records it as a user message there), not in a durable log.
export interface AgentQuestionResolvedPayload {
  sessionId: string;
  turnId: string;
  workspaceId: string;
  workspacePath: string;
  runnerKind: string;
  audit: {
    requestId?: string;
    /** `answered`, `timeout`, or `cancelled`. */
    status?: string;
    /** `human` or `timeout`; absent when nobody decided. */
    decidedBy?: string;
    answers?: Array<{ setId: string; selectedOptionIds: string[] }>;
  };
}

// Emitted after a thread plan change is committed, including the system pause
// at turn end and restart recovery. Metadata only, like the sketch event: plan
// text, notes, and summaries never ride this ungated broadcast. Clients treat
// it as invalidation and reread `GET /api/agent-sessions/:id/plan`. Revision
// order is meaningful only within one planId; a replacement needs a reread even
// when its revision is lower.
export interface AgentPlanChangedPayload {
  schemaVersion: number;
  sessionId: string;
  planId: string;
  revision: number;
}

// Emitted when a session's turn suggestion is published or cleared: a turn
// succeeded with one pending, the next turn started, or the person dismissed
// it. Ids only, like the plan event: the question, button messages, and draft
// are model-authored and never ride this ungated broadcast. Clients reread
// `GET /api/agent-sessions/:id/suggestion`, or clear locally on a null id.
export interface AgentSuggestionChangedPayload {
  schemaVersion: 1;
  sessionId: string;
  /** Null when the suggestion was cleared. */
  suggestionId: string | null;
}

// Emitted for each fixed mutating Git operation on a registered workspace.
// Sanitized like the terminal payloads: identifiers, the operation, the branch
// and commit it produced, and counts — never file content, never a path list,
// and never a remote URL (an HTTPS one can carry credentials in its userinfo).
export interface WorkspaceGitOperationPayload {
  workspaceId: string;
  workspacePath: string;
  operation: LocalWorkspaceGitOperation;
  branch?: string;
  previousBranch?: string;
  commit?: string;
  remote?: string;
  /** Paths the operation acted on. */
  fileCount: number;
  /** Changed paths remaining after it ran. */
  changedFileCount: number;
}

// Terminal (PTY) lifecycle. Sanitized: carries identifiers and, on close, the
// exit code and duration only. Shell input/output bytes are NEVER emitted or
// persisted (they can contain secrets), so these payloads never include them.
export interface TerminalSessionStartedPayload {
  sessionId: string;
  workspaceId: string;
  workspacePath: string;
}

// Emitted after a sketch revision has been persisted, never before: the
// announcement is the acknowledgment. Metadata-only by contract — ids, the
// workspace-relative path, the new revision, the transaction kind, and the
// authorship class. Strokes, labels, and any other sketch content never travel
// on this ungated broadcast channel; clients re-read the sketch through its
// authenticated route on receipt.
export interface SketchDocumentChangedPayload {
  workspaceId: string;
  path: string;
  sketchId: string;
  revision: number;
  /** `created`, `commit`, `undo`, `redo`, `renamed`, or `deleted`. */
  kind: "created" | "commit" | "undo" | "redo" | "renamed" | "deleted";
  /** The path a `renamed` sketch had before. */
  previousPath?: string;
  /** `human` or `agent`; the authorship class, never a name. */
  actorKind: "human" | "agent";
  /** The agent session and turn that made an agent change; absent for a human one. */
  sessionId?: string;
  turnId?: string;
}

export interface TerminalSessionClosedPayload {
  sessionId: string;
  workspaceId: string;
  workspacePath: string;
  audit: {
    exitCode?: number;
    durationMs: number;
  };
}
