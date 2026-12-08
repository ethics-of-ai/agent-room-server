# Runner architecture and maintenance

This document owns AgentRoom's current cross-runner design. Protocol details stay
with each adapter. Trust decisions stay in
[`TRUST_AND_SAFETY.md`](../safety/TRUST_AND_SAFETY.md), and wire behavior stays
in [`API.md`](../api/API.md).

## Boundary and registry

`AgentRunner` is the only runner interface used by session code. Each adapter
maps its native protocol into `CanonicalActivity` plus `RunnerMetadata` before
an event reaches `apps/backend/src/protocol/coding`.

`apps/backend/src/runner/registry.ts` owns every cross-runner behavioral fact:

- `promptDelivery` and `checklistToolName`
- `turnDiffSource`
- `clarifyingQuestions`
- `agentTools`
- `workspaceWritePosture`
- `workspaceSkills`, `skillSourceDirs`, and `skillInvocationPrefix`
- `settingsKeyPrefix` and runner-owned managed settings
- `restoreStrategy`
- `isConfigured`
- `displayName`, for presentation only

Code above `apps/backend/src/runner` and the registry must use those fields. It
must not branch on a runner id. Native payloads and trust vocabularies remain
adapter-owned. In particular, an approval policy, a permission mode, and a
sandbox flag are not one universal permission enum.

`registeredRunnerKinds` is the built-in admission list. The domain runner-id
schema derives from the live registry, which also includes any admitted
`acp_*` adapter. Adding a built-in id is a compatibility decision because the
id can enter `global.runnerKind` in the managed settings file. An older build
treats an unknown value for that known key as an unusable file. Keep the Mac
downgrade guard and update its compatibility vocabulary with any new built-in.

## Current runner policies

| Runner | Standing prompt | Turn diff | Turn checklist | Questions | AgentRoom tools | Workspace skills | Restore | Configured when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `codex` | Per turn | Native runner diff | `turn/plan/updated` in JSON-RPC mode; none in `exec` | Native request | App-server dynamic tools in JSON-RPC mode: plans, sketches, children, suggestions | Always, from `.codex/skills` then `.agents/skills`; `$` invocation | `native_resume` | `CODEX_EXECUTABLE` exists in config |
| `claude_code` | Stable SDK system prompt | Settlement Git delta | AgentRoom's always-loaded `update_checklist` MCP tool | Native `AskUserQuestion` | In-process SDK MCP server: plans, sketches, children, suggestions | Gated by the adapter's workspace-settings rule; `.claude/skills`; `/` invocation | `native_resume` | Always, because the SDK resolves its CLI |
| `deepseek` | Per turn | Settlement Git delta | `todo_write` tool in managed mode, read from `todo/write` events | Native tool in managed mode; prompt contract in custom mode | Private Cordis-pipe relay: questions, plans, sketches, children, suggestions | None advertised | `unsupported` | Executable is configured, plus the patch file in custom setup |
| `cursor` | Per turn | Settlement Git delta | `updateTodos` and `createPlan` tool calls | Native custom tool callback | Custom-tools relay: questions, plans, sketches, children, suggestions | Gated by project settings; all four workspace skill directories; `/` invocation | `native_resume` | Always, because the SDK is bundled |
| `acp_*` | Descriptor-owned | Descriptor-owned | ACP `plan` session update | None in the current external adapter | None | Descriptor-owned | A restore path is required at admission | Its admitted executable definition is present |

The registry and `apps/backend/test/runnerRegistry.test.ts` are the executable
source for this table. Update the guide when a classification changes. Do not
copy the table into client docs or shared guidance.

Every runner, including external ACP agents, receives a checklist reminder
with every turn: the person's requests and follow-ups, and AgentRoom's own
turns such as child-report wakes. For work with two or more distinct steps,
the reminder asks the agent to record the steps with its native checklist
tool if it has one, not as a list in its reply, reuse relevant unfinished
items, and update progress. A single action or a direct answer can proceed
immediately. The reminder travels with the runner prompt even when the thread
has no AgentRoom plan tools. The transcript keeps the person's original
message. A descriptor's `checklistToolName` makes the reminder end with a
sentence naming the runner's tool: Codex in JSON-RPC mode, DeepSeek in managed mode and Claude
Code always. A custom DeepSeek graph is the operator's, so its turns get the
generic reminder. Codex `exec` output maps no checklist events, so an `exec` turn shows no
checklist whatever the agent does.

The reminder is constant, yet it rides every turn, Claude Code's included,
which costs about 80 words of history per Claude Code turn. That is deliberate.
The same directions in Claude Code's cached system prompt got a task list in
one of four live runs.

Live runs so far: Codex and Claude Code each kept a checklist for a three-part
request and none for a one-sentence follow-up. The Claude Code runs went through
the SDK and the compiled backend. No run has gone through a client app, and no
DeepSeek model has been seen calling `todo_write`.
`docs/plans/CLAUDE_CODE_TURN_CHECKLIST_PLAN.md` records the dated runs.

## Claude Code

`ClaudeCodeRunner` uses the Claude Agent SDK with one persistent SDK session
and spawned `claude` process per AgentRoom session. It streams partial message
deltas, cancels through the SDK's `interrupt()`, and resumes with the SDK's
native session id. The adapter owns SDK event mapping and the exact permission
mode vocabulary.

A turn the CLI rejects before calling the model, such as a signed-out CLI,
arrives as a `success` result with `is_error` set. The adapter fails the turn
with the result text rather than the subtype.

Capability discovery reads `accountInfo()` from the same isolated child that
answers `supportedModels()`. Neither is a model call. A first-party provider
that reports `tokenSource: "none"` and no API key source fails the
`claude_login` check as `unavailable`. A `claude auth login` subscription
omits `tokenSource`, so a missing field reads as signed in. Bedrock, Vertex, and gateway providers always pass. The probe
loads no project settings, so a workspace whose project settings supply an API
key helper can read as signed out here and still run turns.

The turn checklist comes from `update_checklist`, a tool the adapter adds to
the `agentroom` MCP server (`claudeCode/checklistTool.ts`). The CLI's own task
tools are deferred behind `ToolSearch`, and the model skipped the load step:
with those tools named in the system prompt, Sonnet 5.5 kept a task list in one
of four runs, and with them named in the per-turn reminder it kept none. The
SDK can keep only an MCP tool out of deferral, so the adapter lists its own
with `_meta["anthropic/alwaysLoad"]`. That puts the tool in the model's list
from the first request, as `thread/start` does for Codex's `update_plan`.

The tool belongs to the adapter, not to the shared agent-tool catalog. It
needs no capability, no turn binding and no dispatcher: each call carries the
whole checklist, `claudeCode/checklist.ts` reads it off the `tool_use` block on
the stream and emits a `plan_updated`, and the handler only acknowledges. A
call with no `steps` array gets an error and leaves the checklist unchanged. The
server therefore exists on every turn's child, including one whose catalog is
empty. The tool's description holds the standing rule (two or more steps, the
whole list each call, not a list in the reply), so the per-turn reminder only
names it. A subagent's call carries `parent_tool_use_id` and is ignored.

The runner no longer sets `CLAUDE_CODE_ENABLE_TODO_TOOLS`. If the operator
sets it, the agent also gets `TaskCreate`, `TaskGet`, `TaskList` and
`TaskUpdate`, and `checklist.ts` still mirrors them: a create applies when its
result carries the new id, an update or delete applies on its result, and an
update for an unknown id is ignored. Settling or cancelling the owning turn
drops pending calls and completed tasks, and a replacement child that reports
the same native session ID inherits the unfinished ones. An older CLI's
`TodoWrite` snapshot maps directly. Whichever tool wrote last defines the
checklist. The mirror is a candidate for removal once the new tool has passed
its live runs.

Project settings, billing, and isolation are trust decisions rather than runner
architecture. See
[`Claude Code workspace configuration and billing`](../safety/TRUST_AND_SAFETY.md#claude-code-workspace-configuration-and-billing).

## Canonical events and compatibility

Adapters produce a discriminated canonical activity. The shared mapper dispatches
on `activity.canonical.kind`, not a native kind prefix or runner id. An
unmapped native event produces no `coding_*` event. Native detail may remain in
the bounded `native` block for diagnostics.

Codex's turn checklist comes from its `update_plan` tool. codex-cli 0.171
offers an app-server thread no `update_plan` by default, so `thread/start` and
`thread/resume` pin `tools.update_plan = { enabled = true }` in the thread's
`config`. The agent still decides when to call it. Told only to "keep your own
checklist current", Codex once wrote a markdown list in its reply, so the
JSON-RPC turn reminder names `update_plan`.

A `plan_updated` step's `status` is always `pending`, `in_progress` or
`completed`. Each adapter maps its runner's spelling through
`runner/shared/checklistStatus.ts`, whose tables hold only spellings found in
that runner's protocol types or fixtures. Any other value, a cancelled item
included, becomes `pending`. The wire field stays an open string, so older
clients still decode it.

Clients decide what an activity is from `activity.canonical` and correlate it
with the runner envelope and stable tool id. Event types, canonical activity
kinds, and runner ids are open vocabularies in clients. Unknown values must
degrade to generic presentation.

The `codex` and `claudeCode` metadata blocks are projections built only by
`legacyMetadata.ts` and `legacySessionMetadata.ts`. Remove them only after
`codingEventContractVersion` moves past 2 and every supported client accepts
the newer floor.

## MCP tool views

A tool can declare its own view under the MCP Apps extension (SEP-1865):
`_meta.ui.resourceUri` names a `ui://` HTML resource on its server. A runner
that can read that resource from the server its agent dialed emits a
`tool_app` event when such a call succeeds. The event carries the view's HTML,
the tool as an MCP `Tool`, the resource's `_meta.ui`, the call's input and its
full `CallToolResult`.
`AgentTurnEventApplier` stores it as an `mcp_app` artifact. A runner that
cannot read the resource emits nothing extra, and the call stays an ordinary
tool activity. Code above the boundary never asks which runner it was.

Only Claude Code emits it today. `ClaudeCodeToolApps` remembers each `mcp__`
tool call. When the call's result arrives without an error, it looks the
tool up in the latest `mcpServerStatus()`. The CLI reports each tool's MCP Apps
`_meta` there when it advertises `mcp_tool_ui_meta_v1`, along with its
description and annotations but no input schema. The status is cached per
child: only a tool name the last status did not list fetches a fresh one, so a
server that changes a listed tool's view mid-session is not noticed until the
child restarts. It then reads the view with
the SDK's alpha `readMcpResource()`, which needs `mcp_read_resource_v1`. The
CLI dials the server and holds its credentials, including a claude.ai
connector's, so the backend never does. The SDK user message's
`tool_use_result` supplies `structuredContent` and `_meta`. The CLI names a
tool `mcp__<server>__<tool>` with every server-name character outside
`[A-Za-z0-9_-]` replaced by `_`, and the lookup reverses that. The session's
message loop awaits the lookup, bounded at 10 seconds, before it routes the
result message. That way the view lands in the turn that made the call, before
that turn's result. A status or resource read that fails or times out, or a
resource whose MIME type is not `text/html;profile=mcp-app`, drops the view
with a warning that names the tool and the reason; the call stays an ordinary
tool activity. A tool with no view is not logged. Nothing reads views while
`ARTIFACTS_ENABLED` is false.

Codex, Cursor, DeepSeek and ACP adapters do not emit views. Whether Codex
app-server can read an MCP resource has not been checked.

A runner can also run a view's own `tools/call` through the optional
`AgentRunner.callToolAppTool`, and sets `supportsToolCalls` on the `tool_app`
event when it can. A runner without the method emits views that cannot call
anything. Code above the boundary checks for the method, never the runner id.

Claude Code implements it with the CLI's `mcp_call` control request, which
runs one MCP tool through the CLI's own client with no model turn and no
`canUseTool` check. No published Agent SDK exposes it on `Query`
(anthropics/claude-agent-sdk-typescript#380), so `ClaudeCodeToolApps.callTool`
sends it through `Query.request()`, which is private in the SDK's types and
which every public control method wraps. `supportsToolCalls` is true when the
query has `request` and `mcpServerStatus`. `claudeCodeSdkPin.test.ts` lists
the SDK versions whose `request()` and CLI handler were checked. Replace the
call with the public method when one ships.

Each call reads a fresh `mcpServerStatus()`, never the view cache. It refuses
a server or tool the status does not list, and a tool whose
`_meta.ui.visibility` leaves out `"app"`, as `unknown_tool`. It then sends
`{ subtype: "mcp_call", tool: "mcp__<server>__<tool>", arguments }` with a 60
second timeout. The CLI answers `{ content, structuredContent, _meta }` and
drops `isError`; `content` can arrive flattened to a string, which the runner
turns back into a text block. The call goes through the session host's
`acquire`, so it counts as activity, and it is `unavailable` when no child is
live. It does not respawn a reaped child.
`docs/plans/MCP_APP_TOOL_CALLS_PLAN.md` records the decision and what is left.

## Persistent child lifecycle

`runner/shared/PersistentRunnerSessionHost.ts` owns child registration,
activity touches, idle timers, teardown, and resumable ids. Adapters supply
spawn, restore, and teardown behavior. They must not copy the host.

A restorable child may be reaped after 30 idle minutes. The next turn resumes
the recorded native conversation in a fresh child with the same explicit
runtime and isolation settings as a fresh start. Session hydration seeds the
native id through `AgentRunner.rememberResumableId`; it never reads a runner's
transcript files.

A runner with `restoreStrategy: "unsupported"` is never idle-reaped. A killed,
cancelled, crashed, or process-restored DeepSeek session cannot continue. The
next turn returns `409` instead of starting an empty conversation under the old
AgentRoom thread.

When a restorable runner reports a different native id after backend hydration,
the backend appends a system message telling the person that the new native
conversation has not seen the existing transcript.

## Background tasks

A runner whose agent runs work beside its turns reports it through two
optional `AgentRunner` members. A runner without them reports nothing, and
the service reads only their absence.

- `watchBackgroundWork(listener)` is called once by the service. The runner
  calls `tasksChanged` with a session's full live list after every change, and
  with an empty list when the child ends. It calls `turnStarted` when the
  agent begins a turn of its own. The service accepts that turn by calling
  `start(turnId)`, which returns the turn's events in `run()` form. A turn the
  service never starts is refused, and the runner drops its events until its
  terminal message. The service refuses while a person's turn runs. The call
  names the runner's latest turn as `afterRunId`, which has already ended. If
  the service is still settling that turn, it starts the new one at once,
  refuses a person's turn until the new one opens, and opens it in the same
  tick the settle frees the session.
- `stopBackgroundTask` stops one listed task. It answers `unknown_task` for a
  task it does not list, and `unavailable` for a listed task this session has
  no way to stop. The service maps those to `404` and `409`.

A child with live tasks counts as busy to the session host, so it is not
idle-reaped. Wire shapes, routes and trust rules live in
[API](../api/API.md#background-tasks) and
[Trust and safety](../safety/TRUST_AND_SAFETY.md#background-tasks).

`claude_code` reads its list from the SDK's `background_tasks_changed` level
signal, leaving out `ambient` entries. It takes progress from `task_progress`,
preferring the `agentProgressSummaries` summary over the step description. A
`task_notification` counts only for a task the level signal listed or that
started backgrounded. Foreground tool calls emit task messages too.

Every prompt is sent with a fresh `uuid`, and a `result` routes to the waiting
turn whose uuid it echoes. A result without an echo falls back to the
oldest-waiting rule. When a merged result echoes an interrupted send and the
follow-up that replaced it, it routes to the follow-up. A `system/init` that
arrives with no AgentRoom turn active or waiting starts an agent turn. So does
a result with `origin.kind: "task-notification"` that arrives with no turn
open. The CLI folds a notification that arrives during a person's turn into
that turn, and answers one that arrives during its own turn in a turn of its
own. Only the result that settles a person's turn clears pending
notifications. A subagent re-run under the same `task_id` with a new `run_id`
is listed afresh.

`codex` lists unified-exec shell commands that outlive their turn, and its
subagents. A thread's shell list comes from `thread/backgroundTerminals/list`,
read when each turn on that thread completes: the session's own thread and
each subagent's. A listed shell's later `item/completed` removes it, and its
late events reach no turn. `thread/backgroundTerminals/terminate` stops one.
A list read that fails, as on an app-server without the method, keeps the
current list. A subagent (multi-agent v2) is listed from the spawning
thread's `subAgentActivity` item of kind `started`, named after the last
segment of its `agentPath`, and stays listed while its own thread has a turn
running. A follow-up turn on that thread lists it again. A nested subagent
names its spawner as `parentId` while the spawner is listed, and so does a
shell an earlier turn of a running subagent left. Stopping a subagent sends
`turn/interrupt` for the child thread's turn, then ends the shells that
thread has running, because an interrupted turn does not stop them. A
subagent is listed before its first `turn/started` names the turn; a stop in
that gap is accepted and sent when the id arrives. The spawning thread hears
nothing of an interrupt, so the list follows the child thread's own
`turn/completed`.

Codex never starts a turn of its own when background work ends. It queues a
finished subagent's result for its spawner without starting a turn, and a
running turn reads that queue only when it samples the model again
(`core/src/agent/control/completion.rs` and `core/src/session/turn.rs` at
`rust-v0.160.0`). When a subagent the session's agent spawned completes or
fails a turn, the runner calls `turnStarted` itself with a turn whose events
are that subagent's last message and a success; no model runs for it. A
failure with no message of the subagent's own posts Codex's error, prefixed
"The subagent failed:". A subagent that finishes during a session turn is
held until that turn settles, so its reply is posted even when the running
turn never read it. When the running turn did read it, the agent may repeat
it in its own words. A stopped subagent posts nothing, nor does a nested one,
which answers its spawner, nor a shell. Subagents that finish in the same
tick, or during the same session turn, share one turn.

Codex 0.160 offers `spawn_agent` only on an explicit request and ignores the
per-thread `multiAgentMode`. Asked for work "in a background task", it worked
in the foreground. `thread/start` and `thread/resume` therefore carry
`developerInstructions` telling the agent to treat a request for background
work as a request to delegate with `spawn_agent` and not wait
(`CODEX_BACKGROUND_DELEGATION_INSTRUCTIONS` in `codex/settings.ts`).

The app-server attaches every thread it spawns to every connection, so a
subagent's `turn/*` and `item/*` notifications reach the session under the
child's `threadId`. Only the session's own thread drives its turns. A known
subagent's thread feeds the background list, and no thread other than the
session's reaches a turn, so a subagent's own commands and messages do not
appear in the transcript. A notification naming another native turn, or a
turn the session already finished, never reaches the running turn. The
running turn's native id comes from `turn/start` or `turn/started` only.

`deepseek` reads its list from the runtime's session events, because the
stdio protocol has no list or stop method. A root `turn/start` that no
AgentRoom turn owns is a turn the runtime started after background work
ended, and the runner offers it through `turnStarted`. Stops go through
AgentRoom's Cordis plugin; a session without a ready plugin answers
`unavailable`. The listing, naming, stop and wake-budget rules live in
[DeepSeek Harness runner](DEEPSEEK_HARNESS_RUNNER.md#background-work).

A child-report wake is not runner background work. The service opens it on
a parent session through `startTurn` with a backend origin, so the runner
sees an ordinary `run()` whose prompt is the report, with AgentRoom tools
bound. The service tries a wake after `openWaitingTurn` on each runner event,
so a turn the runner offered through `turnStarted` always opens first, and a
wake never opens while one waits. Turns the runner starts neither count
toward nor reset the three-wake budget. `deepseek` counts a wake as a
person's turn: `run()` clears its subagent pause and its count of
runtime-started turns. The DeepSeek turn-label race reaches wakes too. A wake
that opens just after a job settles takes the events of the turn the runtime
starts for that job, and the reply to the report then opens as a
`background_task` turn. The report text still reaches the agent. Wire shapes
and the budget live in [API](../api/API.md#report-back-wakes).

## Readiness and discovery

Keep these states separate:

- `registered`: the registry admits the id.
- `configured`: required bootstrap configuration is present. This check starts
  no process.
- `enabled`: the operator has enabled the runner.
- `ready`: the adapter's capability discovery spawned and completed a real
  handshake in this backend process.

`GET /api/runners` serves those states and no policy or tier-3 values.
`ready` is absent until discovery has run. A failed discovery records
`ready: false` and leaves diagnostic text on the bounded capabilities response.

The Mac owns a separate bootstrap readiness answer. It checks bundled
`RunnerBootstrapDescriptor` probes while the backend may be stopped. Those
descriptors also form the child launch-environment allowlist. Never source an
executable path, environment name, Keychain slot, or probe from the backend.

Codex discovery follows `model/list` with the app-server's `account/read`
(`refreshToken: false`) in the same child. A reply with an account, or one whose
provider does not require OpenAI auth, passes the `codex_login` check. No
account where OpenAI auth is required is `unavailable`. A failed or unreadable
reply is `not_checked` and never fails discovery.

Capability discovery must remain lazy. It must not create N probe children at
startup. Current successful results are cached where the adapter's cost makes
that useful. Claude Code and DeepSeek do not cache a result with an
`unavailable` check, and Claude Code drops its cache when a turn fails, so a
repaired sign-in shows on the next read.

### Runner MCP server inspection

An adapter can report its user-configured and hosted MCP servers through the
optional `AgentRunner.listMcpServers(request?)` method. Route handlers and
projection helpers above `apps/backend/src/runner` check only for the method's
presence and never branch on a runner id. Shared sanitization, length and
count bounds, `PublicMcpServer` projection, and the 5-minute in-memory cache
(`CachedRunnerMcpDiscovery`, which deduplicates in-flight probes and never
caches `unavailable` or `cacheable: false` results) live in `runner/shared/mcpDiscovery.ts`.

- `claude_code` (`runner/claudeCode/mcpDiscovery.ts`): spawns one isolated SDK
  query in `process.cwd()` with `settingSources: ["user"]` and no AgentRoom SDK
  MCP server attached, then calls `query.mcpServerStatus()` (and
  `query.accountInfo()` when no `claudeai` servers are present). Verified against Claude Code 2.1.325:
  `settingSources: []` returns zero servers, while `["user"]` returns user,
  plugin, managed, and `claude.ai` hosted servers without loading workspace
  `.mcp.json`. Entries with `source` or `scope` of `sdk`, `project`, or `local`
  are filtered out defensively. When `accountInfo()` reports Claude Code is
  signed out (`claudeCodeLoginCheck` -> `unavailable`) and no `claudeai` servers
  were returned, the report includes a sign-in caveat `message`,
  `suggestedCommand: "claude auth login"`, and skips TTL caching so signing in
  takes effect immediately on the next read.
- `codex` (`runner/codex/mcpDiscovery.ts`): in JSON-RPC mode, spawns one
  app-server probe in `process.cwd()` with `codexChildEnv()`, sends
  `initialize`, and paginates `mcpServerStatus/list`
  (`detail: "toolsAndAuthOnly"`, `limit: 50`, up to 10 pages) without calling
  `thread/start`. `exec` mode and older Codex CLIs that return JSON-RPC
  `-32601` report `inspection: "unsupported"`.
- `cursor`, `deepseek`, and `acp_*`: omit `listMcpServers` because their
  protocols expose no live MCP server inspection API; the route answers
  `inspection: "unsupported"`.

Wire shapes live in [Runner MCP Servers](../api/API.md#runner-mcp-servers), and
redaction, auth, and isolation bounds live in
[Runner MCP server inspection](../safety/TRUST_AND_SAFETY.md#runner-mcp-server-inspection).

## Managed settings

Global settings are declared in `config/globalManagedSettings.ts`. Runner
settings are `ManagedSettingDefinition` values on the owning descriptor. The
settings file schema, environment table, tier table, defaults, patch schema, and
API metadata all derive from those declarations.

The [managed-settings trust contract](../safety/TRUST_AND_SAFETY.md#managed-settings)
owns precedence, tier separation, persistence, migration, and rollback.
[Config API](../api/API.md#config) owns metadata and compatible PATCH addresses.

## Permission requests

`PendingPermissionRequests` uses the shared `PendingRequests` core. Adapters
emit `permission_requested` events and translate selected options through
`answerPermissionRequest`. They do not add runner-specific answer routes.

[Permission approval](../safety/TRUST_AND_SAFETY.md#permission-approval) owns
the trust gate, vocabulary bounds, timeout, cleanup, and audit policy.
[Permission answers](../api/API.md#permission-answers) owns the route and
responses, including a runner without an approval channel.

## Clarifying questions

Questions collect user direction. The
[question trust contract](../safety/TRUST_AND_SAFETY.md#clarifying-questions)
owns admission, bounds, timeout, sensitive-answer storage, and the global kill
switch. [Question answers](../api/API.md#clarifying-question-answers) owns
request ids, answer shapes, and route responses.

Adapter paths:

- Codex handles `item/tool/requestUserInput`. Per-thread config enables the
  tool only while the global question setting is on. The JSON-RPC dispatcher
  refuses every other server request it does not implement.
- Claude Code handles `AskUserQuestion` through `canUseTool`. It refuses
  every other tool that reaches the callback with the CLI's headless behavior.
- DeepSeek's descriptor selects the native `questions.ask` relay in managed
  composition mode. Custom mode parses one valid, line-start, bounded
  `<agentroom-question>` block and continues through a second Harness prompt.
  The managed path omits both the prompt instruction and legacy parser.
- Backend-owned tools ask through the session question channel
  (`agent/SessionQuestionChannel.ts`), not an adapter. `AgentSessionService`
  holds one `PendingQuestionRequests` for them, keyed by session, publishes the
  canonical `question_requested` and `question_resolved` activities on the
  running turn, answers a request id it holds before passing any other to the
  runner, and releases what it holds as cancelled at turn end, cancel, and
  session close. With `clarifyingQuestionsEnabled` off it asks nothing.
- Cursor registers one `ask_user_question` custom tool and always disallows
  the SDK's own `askQuestion`. Since the AgentRoom tool extraction the tool is
  the catalog's `questions.ask` definition, relayed through the generic
  `tools/invoke` host request (see the next section); the original
  `question/ask` request remains as a compatibility shim for the same call.

## AgentRoom tools and dispatch

`apps/backend/src/agentTools/` owns the catalog and the bound dispatcher for
tools a runner's model calls through AgentRoom rather than the provider's own
surface. A tool is defined once as serializable data — stable logical id,
model-facing name, description, concise single-line user-facing `summary` (at
most 200 characters), boolean `readOnly` posture flag, JSON-Schema input and
output, unavailable text, required capability, and feature gate — and registered
statically at module load; there is no runtime tool-definition loader. Handlers
are never registered: each turn's binding
injects them, because a handler closes over the session, the turn, and the
pending stores that own its behavior. Validators, handlers, schemas, and
results stay backend-owned; only the definitions cross to a runner host.
`apps/backend/src/agentTools/publicCatalog.ts` projects the registered catalog
through `GET /api/mcp-servers` (see [Built-in MCP Servers](../api/API.md#built-in-mcp-servers)),
grouping tools in `BUILT_IN_GROUP_ORDER` with live gate status and
descriptor-derived runner support without exposing input schemas or executable
details.

The external interface is four operations:

1. Compose a runner's stable catalog from its descriptor capabilities and the
   global gates (`allowedAgentToolLogicalIds`). Separately narrow the turn's
   allowed names from explicit context.
2. Bind the allowed set to the originating turn (`bindAgentTools`), with a
   turn handle whose liveness ("still the session's live turn") is revalidated
   before every dispatch.
3. Invoke a bound tool by its advertised name; the dispatcher owns the
   allowlist, unavailable-tool refusals, call correlation ids, bounded string
   results, misbehaving-handler containment, and safe-metadata telemetry.
4. Dispose the binding at turn end; late relays are answered, never run, and
   a handler that settles after its turn ended is discarded — the waiting
   transport receives the tool's unavailable text, never the stale result.

Dispatch imposes no timeout of its own — a question's human-wait clock belongs
to its handler — and emits no generic lifecycle activity: the native transport
already reports the call and the question pair reports its own resolution, so
a generic emission would double them. Telemetry carries logical id, name,
correlation id, outcome, and duration only; arguments and results never reach
it. The correlation id is observability, not a durable mutation id.

`RunnerDescriptor.agentTools` owns both transport mode and capabilities, plus
an optional `availableWhen(config)` gate for a transport that exists only under
some configuration. The gate fails closed: a caller that supplies no
configuration gets no tools from a gated descriptor. Codex declares `dynamic_tools` only in JSON-RPC mode,
because the `exec` protocol has no tool channel. Cursor uses `custom_tools`
for the question and plan capabilities. Its host registers every
advertised definition as a custom tool
whose `execute` sends one `tools/invoke` request carrying the tool's name and
the host's current run id; that run id is the generation handle, so a late
callback from a run that is no longer the live turn is answered with the
tool's unavailable text instead of dispatching into whichever turn is active.
The relay is an allowlist, not an executor: names outside the turn's bound set
never reach a handler, and the envelope cannot run a shell command or hit a
backend route. Runners that have not migrated keep their own question paths
unchanged; `mode: "none"` records exactly that.

DeepSeek uses `cordis_pipe` for managed-mode questions. The persistent Harness
child receives the descriptor/gate-derived catalog once over an inherited,
versioned, bounded pipe and registers it through Cordis's `tools` service.
Every prompt gets a new `bind`/`unbind` generation. A live child keeps the
catalog it registered, because replacing it would lose the conversation. A
turn that requires a different catalog fails, and an optional turn continues
with the shared registration notice. Missing optional tool readiness leaves ordinary turns usable and
reports a separate capability check; `AgentRunnerToolSet.required` can require
tool readiness for callers that depend on it. The relay never receives bearer auth or route authority. See the
[DeepSeek runner guide](DEEPSEEK_HARNESS_RUNNER.md#agentroom-cordis-tools).

Codex uses `dynamic_tools`. The adapter derives `thread/start.dynamicTools`
from the catalog and answers the app-server's `item/tool/call` request only
when its `threadId` and `turnId` name the live turn; any other call gets the
tool's unavailable text with `success: false`. Every other server request
method is still refused with `-32601`. `thread/resume` carries no tool list
and does not report the catalog it restores, so the adapter records the names
it declared at `thread/start` beside the resumable thread id. The record
survives an idle reap in the session host. `nativeToolRegistration` hands it
to the service, which persists it as `nativeToolRegistration` in the session
document, and `rememberResumableId` returns it after a backend restart when
the stored thread id still matches. A restored thread with no record (one
started before plan tools, or by a build that did not record it) has an
unknown catalog: a turn that requires tools fails, and an optional turn gets
the unconfirmed-tools notice and still dispatches whatever the thread calls.
Questions stay on native `request_user_input`. See
`runner/codex/dynamicTools.ts`.

Claude Code uses `sdk_mcp`. Each SDK child gets an in-process MCP server named
`agentroom` whose low-level `tools/list` and `tools/call` handlers serve the
catalog verbatim; the SDK's `tool()` helper is not used, because it strips
unknown keys that the strict schemas must refuse. The permission path adds the
exact `mcp__agentroom__<name>` entries to `allowedTools`, derived from the
bound catalog; there is no wildcard. `canUseTool` is supplied only while the
clarifying-question channel is enabled, and it allows exactly those names if
one reaches it. With questions disabled, `allowedTools` alone approves them. A call dispatches into the turn that owns the assistant `tool_use`
id in `_meta["claudecode/toolUseId"]`, never into whichever turn is active,
and fails closed when that id was never observed. Registration is confirmed
once per child through `mcpServerStatus()`. A live child keeps its catalog; a
change takes effect on the next child, including a resumed one. See
`runner/claudeCode/agentTools.ts`.

`runner/shared/agentToolSets.ts` holds the rules every transport shares. An
adapter's own question tool joins the session's tools through
`combineRunnerToolSets`. `promptWithRegisteredTools` compares the turn's
allowed names with what the native transport registered and returns the prompt
to send. A turn with `AgentRunnerToolSet.required` fails when any tool is
missing or cannot be confirmed. An optional turn proceeds with a shared notice
in front of the prompt: one names the missing tools, and the other says the
transport could not confirm any of them. Both tell the model not to claim a
tool's effects. The runner's display name in its errors comes from the
descriptor. Standing instructions
travel in `AgentRunnerToolSet.instructions`; a `system` delivery runner
appends them to its system prompt, and the context assembler places them in
the prompt for the others.

The minimal recipe for adding a tool:

1. Register a definition in `agentTools/` (or its owning module) with a stable
   logical id, the model-facing name, description, concise user-facing
   `summary` (<= 200 characters), boolean `readOnly` flag, bounded input
   schema, unavailable text, required capability, and the feature gate that
   composes it. A parity test holds the advertised schema against the canonical
   validator, and `test/mcpServerRoutes.test.ts` enforces `summary` and
   `readOnly` on every built-in tool.
2. Ensure the owning module is imported for side-effect registration in
   `agentTools/publicCatalog.ts`, and add group metadata to
   `BUILT_IN_GROUP_ORDER` if introducing a new capability group.
3. Add the capability to each descriptor whose native transport has proved it,
   then inject the async handler keyed by logical id from the owning module's
   per-turn factory.
4. Nothing else: catalog advertisement, the public MCP projection, the
   transport relay, dispatcher, and lifecycle binding stay generic.
   `test/agentTools.test.ts`, `test/agentRunnerToolSet.test.ts`,
   `test/deepseekToolRelay.test.ts`, and `test/mcpServerRoutes.test.ts` cover
   composition, lifecycle, public projection, and transport reuse.

The minimal recipe for adding a runner transport:

1. Record its transport mode and supported capabilities in `RunnerDescriptor`;
   code above the runner boundary must not switch on its id.
2. Adapt the native registration/call protocol to `AgentRunnerInput.tools`.
   Preserve the immutable catalog for a persistent child and correlate each
   invocation to the supplied run id and call id.
3. Reuse the shared dispatcher and owning handlers. Prove startup failure,
   cancellation, late/refused calls, replay protection, clean rebinding, and a
   second tool without adding tool-specific branches to the adapter.

### Thread plan tools

`apps/backend/src/plans/` owns thread plans. Each AgentRoom session has zero or
one plan, and every built-in descriptor declares the `plans` capability, so a
supporting runner's model sees six tools: `create_plan`, `get_plan`,
`edit_plan`, `execute_plan`, `update_plan_step`, and `finish_plan`. The owners
are:

- `planModel.ts`: statuses, bounds, the stored plan and receipt schemas, and
  structural invariants.
- `planToolContract.ts`: the six strict input schemas, error codes, and the
  result envelope.
- `planTransitions.ts` and `planReceipts.ts`: pure transitions, settlement and
  restart recovery, and the 64-receipt retry window.
- `ThreadPlanService.ts`: the per-session serialized mutation path and its
  acknowledged commits through the session store.
- `planTools.ts`: catalog definitions, the single handler, result
  serialization, the standing instruction, and the per-turn context.
- `planTurnTools.ts`: composition from descriptor capabilities, a fresh
  binding per turn, disposal before the turn-end transition, and the
  `agent_plan_changed` event. It advertises nothing without acknowledged
  storage, since every call would then report `tools_unavailable`.

Adapters translate these definitions and never restate a name, schema,
description, or instruction. `agentTools/jsonSchema.ts` converts each zod
input schema into the advertised JSON Schema and throws on anything it cannot
express. No transport branches on a plan tool name.
`test/agentToolConformance.test.ts` runs one suite against all four transports,
including a non-plan probe tool that no adapter knows about. The standing
instruction asks the agent to create a thread plan only when the person asks
for or agrees to one. While a thread plan runs, the turn checklist breaks down
its current step.

Creating, editing, and turn settlement never start a turn. `execute_plan`
records that work started and returns to the calling agent, which does the
work with its existing permissions. When a turn ends, fails, or is cancelled,
a running plan pauses; a later user turn resumes it. The standing instruction
treats the stored plan as authoritative and plan text as task data, not
instructions. Wire behavior is in the
[API](../api/API.md#thread-plans), and storage and trust limits are in
[trust and safety](../safety/TRUST_AND_SAFETY.md#thread-plans).

### Repository sketch tools

`apps/backend/src/sketch/agent/` owns the sketch tools. Every built-in
descriptor declares the `sketches` capability, so a supporting runner's model
sees seven tools: list, inspect, create, edit, history, rename, and delete,
each named `agentroom_sketch_<verb>`. The owners are:

- `sketchToolContract.ts`: the strict input schemas, names, descriptions,
  unavailable text, and the standing instruction.
- `sketchInspect.ts`: the compact object lines, the coordinate convention, the
  table line, the piece catalog summary the instruction repeats, the pipe run
  lines, and the 48 KiB result cap. When a sketch has pipes, inspect lists each
  [pipe run](../api/API.md#pipe-runs) after the objects as one JSON line: its
  pipes in order (flow order when it flows), what its two ends meet or
  `loop: true`, its flow, and any conflicting pairs. Runs take the result's
  budget after requested detail and before the object lines, and a note
  counts any left out.
- `sketchToolResults.ts`: listing, refusal, and validation-error text.
- `SketchLifecycleTools.ts` and `sketchConfirmations.ts`: create, own-step
  history, rename, delete, and the questions before deleting a file or
  emptying a sketch.
- `SketchTurnTools.ts`: the handlers. They resolve the sketch in the session's
  workspace through `sketch/index/SketchIndex.ts`, apply the write posture, and call
  `RepositorySketchService.editAsAgent`, which commits as the agent actor and
  publishes `sketch_document_changed` with the session and turn ids. They
  remember the file version of each revision they returned, so the service can
  tell a later AgentRoom edit from an external write.

`agent/SessionTurnTools.ts` is the one composer that joins plan and sketch
handlers into a single `prepareAgentRunnerToolSet` binding per turn and joins
their standing instructions. It is not a plugin seam. Cursor and DeepSeek still
merge their own question tool on top with `combineRunnerToolSets`. A native
thread keeps the catalog it started with, so the turn that starts a session's
thread records the logical ids it registered as `threadAgentToolIds`, and
`sketchToolsAvailable` says whether they hold every sketch tool
([Coding Agent Capabilities](../api/API.md#coding-agent-capabilities)).
Deleting a session releases its turn bindings, its open session-channel
questions, and the sketch file versions remembered for it.

A tool that changes files reads `RunnerDescriptor.workspaceWritePosture`, the
descriptor's reading of its own posture settings. Codex reports `read_only`
for the `read-only` sandbox. Claude Code, Cursor and DeepSeek always report
`writable`: AgentRoom offers Claude Code no read-only permission mode, Cursor's
sandbox bounds where writes land, not whether, and a managed DeepSeek graph
pins `sandbox-policy` to `workspace-write`. A custom DeepSeek graph also reports
`writable`; [Agent sketch tools](../safety/TRUST_AND_SAFETY.md#agent-sketch-tools)
records why that gap is accepted. External ACP descriptors declare none, so
changing tools refuse there until their posture is readable. Each transport's
activity mapping calls `runner/shared/agentToolPrivacy.ts` to apply the
[tool activity privacy rule](../safety/TRUST_AND_SAFETY.md#thread-plans).

### Child thread tools

`apps/backend/src/children/agent/` owns the parent agent's child tools. Every
built-in descriptor declares the `children` capability, so a supporting
runner's model sees five tools: `agentroom_child_start`, `_list`, `_read`,
`_message` and `_stop`. External ACP descriptors declare no tool transport.
The owners are:

- `childToolContract.ts`: the strict input schemas, names, descriptions,
  unavailable text, the JSON result envelope, the tool's own refusal codes, the
  limits and the standing instruction.
- `childTools.ts`: `ChildTurnTools`, the handlers. They close over the calling
  session and resolve a target only when its `parent.sessionId` is that
  session. Start calls `ChildThreadService.create`; message calls
  `startTurn` with a `parent_task` origin; stop calls `cancelTurn`. They keep
  the in-memory replay answers, 64 per session.
- `childOffers.ts`: the worktree offer card an `offer` start asks before it
  creates anything, and the mapping from the question's outcome to the
  start's answers. It asks through `agent/SessionQuestionChannel.ts`, as the
  sketch confirmations do, so the card behaves the same on every runner
  whose turn binds the tools: no runner question channel is involved.

`ChildThreadService` attaches itself to the session service once, through
`AgentSessionService.attachChildren`, because the child service is built on
top of it: the call installs the turn observer (`admitTurn`, `turnEvent`) and
hands a `ChildTurnTools` to `SessionTurnTools`. A second attach throws. `SessionTurnTools` joins the child handlers and instruction to the
plan and sketch ones in the same binding, hands them the same question
channel `ask` it gives the sketch tools, and advertises no child tool to a
session that has a `parent`, so a child's thread never registers them. A
wake binds them as a person's turn does. The children list's
`parentToolsAvailable` reads the thread's `threadAgentToolIds`, so a Codex
thread started before the tools existed reports `false` and keeps reporting
it. A session with no native thread yet reports what its runner would
advertise now, as `sketchToolsAvailable` does. A resumed Claude Code thread registers the new catalog when its next SDK
child starts, but the recorded ids, and so the flag, stay those of the turn
that started the thread.

The capability also admits a child runner. `ChildThreadService` refuses a
runner whose descriptor does not declare `children`, whatever the
configuration gates, so Codex in `exec` mode can still run a child, and an
ACP adapter cannot. A stopped turn on a runner whose `restoreStrategy` is
`unsupported` ends that conversation, because the adapter kills the runtime.
The service records the stop from the turn observer, and the child's
`continuable` is `false` from then on, so `agentroom_child_message` answers
`child_cannot_continue` instead of starting a turn the adapter would fail.

With the question, plan and sketch tools, the catalog is 19 tools. Cursor's
host frame allows 32. Wire behavior is in the
[API](../api/API.md#parent-agent-tools), and the trust rules are in
[trust and safety](../safety/TRUST_AND_SAFETY.md#child-threads).

### Turn suggestion tool

`apps/backend/src/suggestions/` owns the next-step suggestion. Every built-in
descriptor declares the `suggestions` capability, so a supporting runner's
model sees one more tool, `suggest_next_step`. That makes the catalog 20
tools. External ACP descriptors declare no tool transport. The owners are:

- `turnSuggestionModel.ts`: the limits, the one strict zod schema every
  producer's payload passes, and the sentence a refusal returns.
- `TurnSuggestionService.ts`: the state. It holds a turn's payload, publishes
  it when the turn succeeds, drops it on failure or cancel, and clears it
  when the session's next turn starts or the person dismisses it. It learns
  of a new turn from `agent_turn_started` on the event bus, which covers
  person turns and runner-started background turns. It persists nothing.
- `suggestionTool.ts`: the catalog definition, the handler, the result
  strings and the standing instruction.
- `suggestionTurnTools.ts`: `SuggestionTurnTools`, which decides whether a
  session's turn advertises the tool.

A producer hands the service a validated payload and nothing else. The
service alone decides holding, publication and clearing, so a second producer
needs no change outside its own module. The catalog tool is the first.

`SessionTurnTools` constructs the service, exposes it as `suggestions` for
the routes, joins the handler and instruction to the other families in the
same binding, and settles the suggestion right after it releases the turn's
binding. The tool is offered only when all of these hold:

- `turnSuggestionsEnabled` is not off. The definition has no `gate`, because
  a session family never advertises a gated definition, so the family checks
  the switch itself.
- The runner's descriptor offers `suggestions` under this configuration.
  Codex in `exec` mode has no tool channel and gets nothing.
- The session has no `parent`. A child thread reports to its parent agent,
  not to a person reading its transcript.
- The session has no native thread yet, or its `threadAgentToolIds` holds the
  tool.

The last rule means a thread started before the tool existed never gains it.
A native thread keeps the catalog it started with, so offering the tool there
would put a missing-tool notice in front of every prompt. A thread started
while the setting was off stays without it for the same reason.
Runner-started background turns bind no tools, so they produce no suggestion,
and their start clears the one showing.

The handler reads the bound turn's `runId` as the turn id. It returns a plain
sentence for every outcome and never throws on bad input. Wire behavior is in
the [API](../api/API.md#turn-suggestions), and the trust rules are in
[trust and safety](../safety/TRUST_AND_SAFETY.md#turn-suggestions).

## Images and turn settings

`AgentRunner.validateInputParts` is the image boundary. Codex JSON-RPC uses
local image paths. Claude Code and Cursor inline bounded base64 content in their
SDK messages. An ACP child receives images only after its own handshake
advertises `promptCapabilities.image: true`; accepted ACP prompt images have a
16 MiB total decoded-byte cap. Unsupported images fail explicitly.

Turn model, reasoning, and speed values come from
`GET /api/coding-agent/capabilities`. A selection not advertised by the chosen
runner fails instead of being dropped. ACP maps only the reserved `model` and
`thought_level` selectors. It does not expose `mode`, since that value can
widen the agent's sandbox without the tier-2 settings gate.

## Model catalog

`apps/backend/src/runner/modelCatalog.json` holds the static model data. It has
the Codex offline fallback list with each model's effort levels and fast-mode
flag, the Claude Code effort vocabulary and offline fallback list, the Cursor
offline fallback list with each model's depth parameter name, and the whole
DeepSeek list. `runner/modelCatalog.ts` validates it with zod when the backend loads, so
a bad edit fails startup and `modelCatalog.test.ts` rather than a turn.

Live discovery wins wherever a runner has it: Codex `model/list`, Claude Code
`supportedModels()`, and Cursor `models/list`. The Codex fallback is converted
to `model/list` entries and mapped by the same code as a live reply. ACP takes
nothing from the file. An operator-configured model is always the default.
Without one, DeepSeek uses the `DEFAULT_DEEPSEEK_MODEL` constant, the Codex and
Cursor fallbacks use their `isDefault` entry (the test pins Cursor's to
`DEFAULT_CURSOR_MODEL`), and the Claude Code fallback uses its first entry. The file is hand-edited and mirrored
with the rest of `apps/backend`.

An operator's local copy at `$AGENTROOM_HOME/config/models.json` is read once
at startup. Each runner section it lists replaces the bundled section, and
omitted runners keep the bundled data. A missing copy is normal. An unreadable,
oversized, or invalid copy is logged and ignored, so a bad edit cannot stop the
backend. The macOS Models pane writes this copy; see
[`MACOS.md`](../clients/MACOS.md#model-catalog). The trust posture is in
[`TRUST_AND_SAFETY.md`](../safety/TRUST_AND_SAFETY.md#model-catalog).

## External ACP adapters

The ACP v1 adapter is off by default. `ACP_ADAPTERS_ENABLED` gates a whole
`ACP_ADAPTERS` definition list. Definitions are tier 3 and never appear in
managed settings or public runner projections.

Admission requires an absolute, non-symlink, executable regular file. The
backend builds fixed argv without a shell. The child receives a small
environment allowlist plus explicitly granted names, including credentials;
`AUTH_TOKEN` is always excluded. See the
[ACP environment policy](../safety/TRUST_AND_SAFETY.md#external-acp-adapters).
Transport frames, depth, stdout, stderr, requests, timeouts, and outbound image
bytes are bounded.
AgentRoom declines ACP filesystem and terminal capabilities, refuses permission
requests unless the adapter's tier-2 policy allows another answer, and admits
only agents with a verified restore path.

Ids use the `acp_*` namespace. Settings prefixes must be unique and
non-prefixing across external and built-in runners. A collision rejects the
whole candidate set.

Run [`ACP_CONFORMANCE.md`](ACP_CONFORMANCE.md) against a real agent after a
protocol, admission, permission, image, discovery, or restore change.

## Adding or changing a runner

1. Decide whether the runner is a built-in id or an operator-defined ACP
   configuration. Record the downgrade and client compatibility effect before
   adding a built-in id.
2. Add or update the adapter behind `AgentRunner`. Keep protocol parsing,
   native settings, native permission vocabulary, and native metadata inside
   its directory.
3. Add one descriptor row for every shared policy. Make the built-in admission
   list and its test change explicit.
4. Map native activity into the canonical union. Give unmapped events no shared
   meaning.
5. Reuse `PersistentRunnerSessionHost` and the shared pending-request stores.
   Declare restoration honestly.
6. Add descriptor-owned managed settings and a bundled Mac bootstrap descriptor
   only where the runner needs them. Keep tier-3 values out of public metadata.
7. Update the shared Swift DTOs and generic client fallbacks. Bespoke
   presentation may name the runner, but baseline operation may not depend on
   it.
8. Verify registry enforcement, settings parity and migration, capabilities,
   lifecycle, canonical events, questions or permissions, session durability,
   Mac bootstrap, unknown-runner client behavior, packaging, and downgrade
   handling.

## Current open checks

- DeepSeek restore remains `unsupported`. At the current pin `session/resume`
  reattached a persisted session after a graceful shutdown, but the adapter
  does not call it and crash recovery is untested. Session-event coverage with
  a real provider and composed skill discovery also need deliberate
  observation. See [`DEEPSEEK_HARNESS_RUNNER.md`](DEEPSEEK_HARNESS_RUNNER.md).
- Cursor release checks remain in
  [`CURSOR_SDK_RUNNER.md`](CURSOR_SDK_RUNNER.md), including redistribution,
  signed nested binaries, account requirements, and live SDK drift.
- Plan tools have live evidence for Codex (codex-cli 0.158.0-alpha.2.1) and
  Claude Code (SDK 0.3.283 under `bypassPermissions`) only. Still open:
  Claude Code's exact `allowedTools` entries under `default`, `acceptEdits`,
  and `dontAsk`; Codex `thread/resume` restoring the recorded dynamic tools,
  including a thread started before plan tools; and Cursor and managed DeepSeek
  model turns calling the tools. Cursor and DeepSeek advertise plan tools on
  the strength of the transport conformance suite, which is what "verified"
  means for default advertisement.
- Legacy runner metadata remains until the advertised coding-event contract
  floor moves past version 2.
