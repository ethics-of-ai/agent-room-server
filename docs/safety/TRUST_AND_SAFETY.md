# Trust and safety

This document owns AgentRoom's trust decisions, gates, bounds, rationale, and
known limitations. The [API](../api/API.md) owns wire shapes. The
[runner guide](../engineering/RUNNERS.md) owns adapter architecture.

## Security model

AgentRoom is a personal-use system running on an operator's Mac. Registered
local workspaces are the only session targets. The backend owns workspace
access, runner execution, session state, events, and audit. Clients submit
bounded requests; they do not receive provider credentials or a general process
execution API.

When `AUTH_TOKEN` is configured, every mutating HTTP route requires its bearer
token. Reads that expose workspace structure or content, session content,
artifacts, editor assets, spatial documents, questions, Git state, and file
search use the same bearer check explicitly. WebSocket routes authenticate in
their handlers because an upgrade is an HTTP GET.

`WS /api/events` is the existing exception: it is not bearer-authenticated.
Recent events are also available through the ungated status and logs reads.
Live assistant and tool-output events contain bounded text that can include
workspace source content. File and Git mutation events carry metadata only.
Child diagnostics must remain bounded and secret-redacted; sensitive question
discussion follows the [question storage rules](#clarifying-questions) below.
Output limits and diagnostic redaction do not remove source text from the live
stream. Closing this broadcast-read gap remains future hardening.

`AUTH_TOKEN` is removed from every runner child and terminal environment. It is
an API transport secret, not a runner credential. Child-authored diagnostics
pass through `util/redactSecrets` before reaching responses, events, logs, or
durable audit. This redaction covers labelled secrets and bearer values; it is
defense in depth, not a substitute for environment isolation.

## Configuration and secrets

### Managed settings

`$AGENTROOM_HOME/config/settings.json`, with a development fallback under
`.agentroom/config`, contains only managed preferences and trust posture. It
never contains bootstrap, secret, executable, bind, storage, or process-start
settings. In particular, `AUTH_TOKEN`, runner executable paths and arguments,
`TERMINAL_SHELL`, `HOST`, `PORT`, `STATE_DIR`, `WORKSPACE_ROOT`, and
`AGENTROOM_HOME` are not managed keys and cannot be read or patched through
`/api/config`.

Settings resolve in this order: process environment, managed file, code
default. An environment value locks its key. The API reports it as
`source: "env"` and `editable: false`; a file value at that address is inert.
Configuration is snapshotted at process startup. Every managed change requires
a backend restart, and only the macOS app controls that restart.

Trust-tier settings are remotely editable only while the environment-only,
default-off `REMOTE_SETTINGS_ADMIN` master switch is on. While it is off, a
PATCH naming a tier-2 setting returns `403`, and metadata reports that setting
as not editable. The switch is deliberately not a managed setting, so a bearer
token cannot grant itself trust-posture administration.

Global definitions live in `config/globalManagedSettings.ts`; runner-owned
definitions live on `RunnerDescriptor`. Schemas, tiers, environment names,
defaults, API metadata, and PATCH validation derive from those definitions.

The current file format is schema version 2, with `global.<field>` and
`runners.<runnerId>.<field>` addresses. A version-1 flat document is still read
and is migrated as a whole on the next write. Reads never rewrite it. Unknown
runner namespaces and fields are preserved but not applied. A malformed known
value invalidates the whole file. A version-2 file containing a legacy top-level
key is rejected. A newer schema version is reported separately as unsupported
and is not reset automatically.

During version-1 migration, known nested addresses that were previously inactive
are dropped. Carrying them into version 2 could silently activate a trust value
the operator's running backend had ignored; only unknown nested entries survive.

Rollback conversion writes the flat, unversioned version-1 form. It refuses a
default `runnerKind` unknown to the older release instead of substituting a
runner. Writers accept only versions 1 and 2 and sort keys deterministically.

An unreadable, invalid, or unusable settings file is dropped whole and the
backend uses conservative defaults. A write refuses to merge into an invalid
file, publishes atomically through an exclusive sibling temporary file, uses
mode `0600`, and is serialized by a process-local mutex. Cross-process writes
from the backend and macOS app are last-write-wins; adding an optimistic token
is noted hardening.

`GET /api/config` is LAN-readable and exposes posture, not secrets. Each managed
setting appears at both its canonical version-2 address and its legacy flat
address while compatibility requires it. A PATCH may use either address but
may not name both for one setting. `valueKind` and `options` describe the schema.
`config_reloaded` and its audit projection carry changed key names only, never
values.

### Model catalog

`$AGENTROOM_HOME/config/models.json` is operator data, like `settings.json`,
but it is not a managed setting. No route reads or writes it, so a bearer
token or paired client cannot change it. Only the Mac app writes it. It
decides which model ids the fallback and DeepSeek pickers offer and which one
an unconfigured Codex, Claude Code, or Cursor fallback turn runs, so it can steer
provider usage. It cannot override live discovery or an operator-configured
model. The backend reads at most 256 KiB, validates it with the same strict
schema as the bundled catalog, and uses the bundled catalog when it fails.

### Runner catalog and readiness

`GET /api/runners` exposes only runner id, display name, `registered`,
`configured`, `enabled`, and optional observed `ready`. Descriptor policy and
tier-3 bootstrap data never leave the backend. Unknown runner ids render as
themselves and are never coerced to a built-in identity.

Readiness has two authorities:

- Backend readiness records whether the adapter's existing capability probe
  spawned and handshook successfully. The runner read starts no probe. `ready`
  is absent until observed, false after a failed probe, and in-memory only.
- macOS bootstrap readiness checks local prerequisites while the backend may be
  stopped. Bundled `RunnerBootstrapDescriptor` values define executable,
  file-presence, and Keychain-presence probes. File and Keychain probes never
  read or return credential content.

The backend writes the same non-secret identity and availability projection to
`$AGENTROOM_HOME/config/runners.json` for stopped-backend macOS use. It excludes
runtime readiness and all bootstrap details. The backend never reads it.

### Built-in MCP server catalog

`GET /api/mcp-servers` is an ungated posture read because it returns only
code-owned metadata for AgentRoom's built-in tool catalog: server and group
labels, concise human tool summaries, `readOnly` flags, active feature-gate
state, and descriptor-derived runner ids. It never returns tool input or output
schemas, standing prompt instructions, unavailable texts, adapter-internal
shims, executable paths, credentials, workspace paths, or session data, and it
spawns no runner or MCP child process.

### Runner MCP server inspection

`GET /api/runners/:runnerKind/mcp-servers` inspects a runner's own user and
hosted MCP servers and crosses a stricter trust boundary than the built-in
catalog:

- **Bearer-authenticated.** When `AUTH_TOKEN` is configured, the route checks
  `authorizedForRead` and returns `401` on a missing or wrong token.
- **On-demand and isolated from workspaces.** Inspection runs only when called
  and never runs at backend startup, on `GET /api/runners`, or on
  `GET /api/mcp-servers`. Probes run in the backend's own working directory,
  never a registered workspace, so Settings inspection never loads or executes
  workspace `.mcp.json`, `.codex/config.toml`, or `.cursor/mcp.json` files.
  Claude Code passes `settingSources: ["user"]` with no AgentRoom SDK MCP
  server attached (verified against Claude Code 2.1.325 to return user, plugin,
  managed, and `claude.ai` hosted servers while excluding workspace
  `.mcp.json`) and defensively drops any `sdk`, `project`, or `local` entries.
  Codex initializes a throwaway app-server child with `codexChildEnv()` and
  calls `mcpServerStatus/list` without calling `thread/start`.
- **Config, schema, and secret stripping.** All server `config` fields
  (`command`, `args`, `env`, `url`, `headers`, `auth`, credentials, and
  filesystem paths) and all tool `inputSchema`, `outputSchema`, and `_meta`
  fields are dropped before projection. Runner and server error text passes
  through `util/redactSecrets`.
- **Untrusted text and size bounds.** Server names (128 chars), summaries (240
  chars), delivery or error notes (300 chars), tool names (128 chars), and tool
  summaries (240 chars) have control characters collapsed and lengths clamped.
  Suggested commands have control characters collapsed and values exceeding 128
  chars are omitted rather than truncated into a broken command.
  Responses are bounded at 100 servers per runner, 200 tools per server, and 10
  pagination pages on Codex. Successful probes cache in memory for 5 minutes
  per runner; `"unavailable"` failures and signed-out partial probes are never
  cached.
- **Workspace MCP configs stay outside Settings.** Workspace-scoped MCP servers
  continue to follow each runner's workspace-settings posture documented under
  [Built-in runner posture](#built-in-runner-posture).

## Runner execution

The built-in runners are `codex`, `claude_code`, `deepseek`, and `cursor`.
Each runs on the backend behind `AgentRunner`. Sessions pin a runner kind at
creation. Policy above the runner package cannot branch on runner identity.

Restorable persistent children are idle-reaped after 30 minutes. Codex, Claude
Code, and Cursor resume through native identifiers with the same explicit
runtime settings used for a new child. DeepSeek declares restoration
unsupported, is not idle-reaped, and cannot continue the same AgentRoom session
after cancellation or child loss. `PersistentRunnerSessionHost` owns the shared
lifecycle.

### Session persistence

Each session is written through to `STATE_DIR/sessions/<sessionId>.json`, in a
directory created with mode `0700`. The record contains the session, turns,
messages, native resume id, each turn's last
[turn checklist](#turn-checklists), and the [thread plan](#thread-plans) with
its mutation receipts. It is intentionally not redacted because a
redacted transcript would corrupt the conversation, and its reads require the
bearer token when configured.

Every mutation schedules a coalesced per-session write. Persistence does not
depend on graceful shutdown. `SIGINT` and `SIGTERM` still close the backend
under a two-second ceiling so runner, terminal, and store disposal can run; a
second signal exits immediately. The expected-parent watchdog remains abrupt.

A turn running at restart settles failed with `Backend restarted during this
turn`. A recorded native id is seeded into its runner; the backend never reads
provider transcript files to reconstruct the conversation. If the runner starts
a different native conversation, AgentRoom appends a system message explaining
that the new agent has not seen the preceding thread. A restored session whose
descriptor has no restore strategy refuses its next turn with `409`.

Deleting a session tears down its runner and attachments, prevents late writes
from recreating the document, then removes the record before reporting success.
Newer or invalid session documents are left untouched and not served. The
document is schema version 3. A version 1 document is migrated in memory with
no plan, and a version 2 document gains only the version, since its turns have
no checklists. Either is rewritten at version 3 by its next change of any
kind, not by a read. A build that predates version 3 leaves those rewritten
documents alone and does not serve them, so downgrading hides every session
changed since the upgrade until a newer build runs again. The bump exists for
that reason: an older build's parser strips unknown keys and would rewrite the
document without its checklists. There is no retention cap on session
count, age, or thread length.

### Permission approval

An interactive approval can exist only when the runner's tier-2 posture selects
`ask`. Client connection never changes that posture. The bearer-authenticated
permission route selects one option the agent offered for one outstanding
request. It cannot name a tool, command, or path, invent an option, or answer a
request in another session.

The wait is five minutes. Timeout applies the configured conservative fallback.
Pending requests are in memory, capped at 8 per session, and released on turn
settlement, child loss, or session deletion. An accepted vocabulary has at most
16 unique exact option ids, each at most 200 characters; malformed, duplicate,
empty, or overlong options are not offered to clients. The resolved event
records request id, option, result, and `human`, `policy`, or `timeout`
authority. Durable audit never stores the proposed tool call.

Runner postures remain distinct. Codex approval policy, Claude Code permission
mode, Cursor's fixed SDK behavior, and each ACP adapter's permission policy are
not collapsed into a universal enum.

### Clarifying questions

Questions are direction, not authorization. The bearer-authenticated answer
route accepts only AgentRoom-minted request, set, and option ids, selects only
offered options, and accepts free text only where invited. At least one set must
be answered; a required set needs a nonblank discussion value. The pending read
and session message history are bearer-gated.

A batch waits for ten minutes, then tells the runner nobody answered. Timeout
never chooses an option. Cancellation and child loss resolve without an
authority. Pending batches are in memory, capped at 8 per session, with no more
than 8 sets and 8 options per set. Text is bounded at every boundary. Invalid
batches are refused rather than truncated into a changed vocabulary.

Audit stores request id, status, authority, and selected option ids. Ordinary
free text is appended to the bearer-gated session history as a user message.
Text from a `sensitive` set is sent to the agent but omitted from events,
history, audit, and logs. The model can later restate it, so this is a storage
rule, not a model non-disclosure guarantee.

Codex enables only its `request_user_input` path per thread and refuses every
other unexpected server-to-client request. The thread config also enables
Codex's `update_plan` tool, which only records the turn checklist and grants no
file, shell or network access. Claude Code handles
`AskUserQuestion` in `canUseTool` and refuses any other tool reaching that
callback. Cursor registers one `ask_user_question` custom tool and always
disallows the SDK's `askQuestion`; the host relays tool calls over one
bounded, allowlisted envelope (`tools/invoke`) that can reach only a tool
bound to the originating turn — matched on the host's run id — and can never
execute an arbitrary tool name, shell command, or backend route. Managed
DeepSeek uses the shared question catalog and pending store over its bounded
Cordis pipe. Generic tool activity excludes question arguments and results.
Custom-mode DeepSeek accepts one line-start `<agentroom-question>` JSON block, capped at 64 KiB;
malformed, inline, incomplete, oversized, or later blocks remain prose. A
valid DeepSeek answer continues through a second Harness prompt while the same
public turn remains open.

`clarifyingQuestionsEnabled`, env `CLARIFYING_QUESTIONS_ENABLED`, is a tier-1
preference and defaults on. When off, no runner receives a question channel and
Codex's per-thread flags are pinned false.

### Thread plans

Plan tools add no authority. `execute_plan` only records that work started;
the agent does the work with the runner's existing posture, sandbox, and
approvals. No plan transition starts a turn, runs a command, or changes a
permission, and there is no HTTP route that mutates a plan or dispatches a
tool. A call's session and turn come only from the binding, never from its
arguments, and the backend refuses a call whose turn is no longer live. The
liveness check runs immediately before the write starts, after any earlier
write for the session finishes, so a turn that ends while its call waits
changes nothing.
Completion is the agent's own report. The backend checks transitions and
bounds, not whether the work was done.

Claude Code runs the tools from an in-process MCP server. Under every
permission mode the runner puts exactly the `mcp__agentroom__<name>` entries
derived from the bound catalog in `allowedTools`. While the clarifying-question
channel is enabled, `canUseTool` also allows exactly those names if one reaches
it; with the channel disabled there is no `canUseTool` callback and
`allowedTools` alone approves them. No wildcard or other MCP tool gains
approval through this path. Codex, Cursor,
and managed DeepSeek run the tools as backend callbacks with no provider
approval step, so their postures are unchanged.

Every text field is bounded in UTF-16 code units, and a plan is at most 64
steps and 32 KiB serialized. Mutation input and each tool result are at most
40 KiB, and the per-turn plan context is at most 2 KiB. Oversized input is
refused whole, never truncated. The session document keeps the latest 64
mutation receipts: operation id, tool id, a SHA-256 of the arguments, the
applied plan id and revision, and the turn id. Receipts hold no plan text and
never leave the backend. For Codex it also keeps `nativeToolRegistration`: the
thread id and the AgentRoom tool names that thread declared, so a restored
thread's tools can be confirmed. It holds names only, never arguments or
results, and is not part of the session summary.

A plan mutation succeeds only after the session document with the new plan
and its receipt is written and renamed into place. Ordinary transcript writes
go through the same per-session writer and always carry the committed plan, so
a failed candidate cannot be saved later. When a write's outcome is unknown,
the backend reads the file back and holds later writes for that session until
it knows; the plan read answers `503` meanwhile. It also answers `503` while
a turn-end pause or restart recovery is not yet saved, because the committed
snapshot could still say `running`. The guarantee covers backend
process restart, not power loss beyond the existing file-store behavior.

The plan read is bearer-gated. `agent_plan_changed` carries only ids and a
revision, is not written to durable audit, and dispatcher telemetry never
records tool arguments or results. Plan text stays out of status snapshots and
session lists. On all four transports, the activity for any AgentRoom catalog
tool (plan, sketch, or question) keeps the name and call id and drops
arguments and results before it reaches `agent_turn_activity` and
`/api/events`, so plan text and sketch geometry do not reach the broadcast
stream through tool activity.

### Turn checklists

A turn checklist is the runner's own todo list, reported through the
runner's existing channel. AgentRoom adds no route that changes one. Ticking
an item never changes the thread plan. Claude Code is the one runner whose
checklist tool AgentRoom supplies, because the CLI hides its own; see
[Claude Code workspace configuration and billing](#claude-code-workspace-configuration-and-billing).

The session document stores the last checklist of each turn: at most 50
items, with each item's text and the explanation at most 1,000 UTF-16 code
units, cut on a code-point boundary. The checklist read is bearer-gated like
the transcript and returns at most 100 turns. Stored checklists stay out of
session lists, the status snapshot's session fields, durable audit, and turn
telemetry. The live `coding_plan_updated` event carries the same model-authored
text on `/api/events` and in the status snapshot's recent-event replay, as it
did before storage.

### Turn suggestions

A turn suggestion is text the model wrote, offered to the person as a next
step. It grants the agent nothing. The rules that keep it that way:

- **Nothing sends without a tap.** The backend never starts a turn from a
  suggestion. Accepting a draft only fills the composer. A card button sends
  its message because the person tapped it, through the same turn route and
  with the same authority as a message they typed.
- **The card shows what a button sends.** A button's message becomes the
  person's own turn, so the client shows each message in full beside its
  label. The cap on a message's length is what makes that possible. A short label
  cannot hide a different instruction.
- **The text is bounded and plain.** One strict schema caps the length of
  every string, allows at most two buttons, and refuses unknown fields. The
  [API reference](../api/API.md#turn-suggestions) lists the bounds. The schema
  refuses control characters other than a line break in a message or draft,
  and the Unicode bidirectional overrides and isolates, which could make a
  displayed message read differently from the text a tap sends.
- **The broadcast carries ids only.** `agent_suggestion_changed` holds the
  session id and the suggestion id. The text is read through a bearer-gated
  route, like the plan and the transcript. Dismissal is a mutating route and
  requires the bearer token when `AUTH_TOKEN` is set.
- **Only a succeeded turn shows one.** A failed or cancelled turn drops its
  pending suggestion, so a turn the person stopped cannot leave a button
  behind.
- **Memory only.** The service keeps the suggestion in memory and writes it
  to no session document or audit log. A backend restart loses it.

Child threads and runner-started background turns get no suggestion tool. The
tool call that produced a suggestion is recorded and shown like any other
AgentRoom tool call, in the transcript's tool group.

`turnSuggestionsEnabled`, env `TURN_SUGGESTIONS_ENABLED`, is a tier-1
preference and defaults on. When off, no new thread is offered the tool, the
read returns nothing, and nothing is published. Wire behavior is in the
[API](../api/API.md#turn-suggestions).

### Context compaction telemetry

Compaction events report only start, completion, failure, and numeric occupancy
facts supplied by the runner. Model-authored summaries and error text do not
cross the adapter boundary. The channel cannot trigger compaction and adds no
route, setting, gate, or write path.

A compaction threshold is present only when the runner supplies it. A valid
disabled response clears it; failed or malformed control reads preserve the
last known value. Claude Code's bounded five-second control read is asynchronous,
starts no child, and makes no model call. Occupancy updates use the existing
token-usage path and persist with session metrics.

### Background tasks

A runner's background tasks are its own work, run with the same authority as
its turns. AgentRoom only reports them and can ask the runner to stop one. It
adds no way to start one.

- **Lifetime.** A child whose runner lists a live task is not idle-reaped,
  because reaping would kill the task. Such a child runs until its tasks end,
  someone stops them, the session is deleted, or the backend stops. Tasks the
  runner flags as housekeeping (Claude Code's `ambient`) are not listed and do
  not keep a child alive.
- **Content.** Task descriptions, progress lines and the summaries in a turn's
  `trigger` are model-authored, pass through `util/redactSecrets`, and are
  bounded (200 characters, 500 for a summary). A Codex task's description is
  the shell's command line, the same text its transcript tool row shows. The
  live list rides the session record, so the session reads and
  the unauthenticated `WS /api/events` and status reads carry it, under the
  broadcast exception [above](#security-model). The list is held in memory and
  never written to the session file. An agent-started turn's `trigger` and
  opening system message are persisted with the turn.
- **Stopping.** The stop route is a mutation and requires the bearer token
  when `AUTH_TOKEN` is configured. It reaches only a task the session's runner
  currently lists, and the runner decides what stopping means.
- **Agent-started turns.** A turn the agent starts after its background work
  finishes spends tokens without a person's message. It binds no AgentRoom
  tools, so plan and sketch calls in it fail closed. A Codex subagent's reply
  turn is different: AgentRoom posts the subagent's own last message and runs
  no model, so it spends nothing. In the managed DeepSeek graph, finished jobs
  wake the agent at most three times in a row before a person's message
  refills the budget (`maxConsecutiveWakes: 3`). Subagent wakes have no budget
  upstream, and a woken turn can start another subagent, so the chain has no
  natural end. AgentRoom caps it: from the third turn in a row the agent
  starts on its own, its plugin refuses new subagents until a person's next
  turn. Subagents already running still wake the agent once each when they
  end. A custom graph without the plugin gets no cap. Stopping a DeepSeek task
  also wakes the agent, because the runtime tells it the task was stopped.
- **Codex delegation instruction.** Every Codex thread AgentRoom starts or
  resumes carries the one developer instruction described in
  [Runner architecture](../engineering/RUNNERS.md#background-tasks). It adds
  no tool or permission; `spawn_agent` is already offered by Codex, and its
  subagents run with the thread's own sandbox and approval policy.

Claude Code's `agentProgressSummaries` is on for every session. The SDK forks
each running subagent's conversation about every 30 s to write its progress
line. Each fork is a model call billed like the session's own, and reuses the
subagent's prompt cache.

## Built-in runner posture

### Codex workspace configuration and network

AgentRoom's Codex JSON-RPC sessions default to `danger-full-access` with
approval policy `never`. A default Codex turn is not sandboxed or
filesystem-bounded to the registered workspace and can reach the network, the
same class of posture as Claude Code's `bypassPermissions`. The default was
`workspace-write` until 2026-11-27. Under that sandbox Codex cannot write
`.git`, so a turn could not commit, while Claude Code turns on the same Mac
could.

`workspace-write` and `read-only` are tier-2 opt-ins. The backend explicitly
pins approval policy and sandbox mode on start and resume, so a workspace
project config cannot override them. Under `workspace-write` it also pins
`sandbox_workspace_write.network_access`, which defaults to off, in both
states. A full-access thread carries no network pin because nothing confines
its network.

The Mac app's retired "Allow fetch, pull, and push" toggle wrote
`workspace-write` and network off whenever it was off, and `danger-full-access`
and network on whenever it was on. The app clears either exact pair once on
upgrade and records the migration. Clearing the off pair lets the new default
apply. Clearing the on pair changes nothing under full access, and it stops the
leftover network value from opening the network inside a sandbox the operator
turns on later. A sandbox the operator chooses afterwards stays.

Codex itself loads the workspace `AGENTS.md`, `.codex/skills`,
`.agents/skills`, and `.codex/config.toml`. Project config may register MCP
servers and hooks that execute on the Mac. Starting a thread also records the
workspace as trusted in the operator's Codex config. Other nested sandbox keys,
MCP configuration, and hooks are not exhaustively shadowed by AgentRoom. There
is no honest partial-isolation toggle. Do not register a workspace for Codex if
its committed Codex configuration is untrusted. Capability discovery starts no
thread and loads none of this project configuration.

### Claude Code workspace configuration and billing

Claude Code defaults to `bypassPermissions`, including the SDK's required
dangerous-skip opt-in. It is not sandboxed or filesystem-bounded to the
registered workspace. Stricter `acceptEdits`, `dontAsk`, and `default` modes are
tier-2 managed alternatives.

At `bypassPermissions`, `CLAUDE_CODE_LOAD_WORKSPACE_SKILLS` defaults true and
loads the whole SDK `project` settings source: `.claude/skills`, `CLAUDE.md`,
subagents, `.claude/settings.json` hooks and permission rules, `.mcp.json`
servers, `env`, and `apiKeyHelper`. Hooks and stdio MCP servers can execute at
session initialization before a model turn. Only trusted project configuration
should be registered.

Under a stricter permission mode, the runner forces `settingSources: []` so
project hooks and permissions cannot widen the selected posture. Setting
`CLAUDE_CODE_LOAD_WORKSPACE_SKILLS=false` also gives full SDK settings
isolation. The discovery probe always uses `settingSources: []` in the backend
working directory.

The SDK project source excludes interactive `user` and `local` settings, but
`CLAUDE.md` and skills discovery walks from the registered cwd into ancestors.
A workspace registered inside a larger repository can therefore load files
outside the registered subtree. Skill enablement is not a filesystem sandbox.

The runner removes `ANTHROPIC_*` and `CLAUDE_CODE_OAUTH_TOKEN` so trusted
workspaces bill the Mac user's `claude login` subscription. The tier-2
`CLAUDE_CODE_INHERIT_PROVIDER_AUTH` opt-in preserves provider environment
credentials instead. Loaded project settings can reintroduce an API key, auth
token, or credential helper after the scrub, so deterministic billing requires
a trusted workspace or project settings disabled.

Every Claude Code turn's child gets AgentRoom's in-process `agentroom` MCP
server, with `mcp__agentroom__update_checklist` pre-approved by exact name
under every permission mode. The tool takes a list of steps and answers with a
fixed acknowledgement, or a fixed error when the list is missing. It reads and writes nothing, and it grants no file,
shell or network access. The adapter reads the checklist from the call as it
appears on the SDK stream. The isolated capability probe gets no server.

The runner no longer sets `CLAUDE_CODE_ENABLE_TODO_TOOLS`. An operator's own
value still reaches the child with the rest of the environment and turns on
the CLI's task-list tools, which keep their state in the CLI session.

### DeepSeek Harness

AgentRoom drives an operator-installed `dsh` launcher, booting its own empty
`agentroom` profile with the composition as a `--patch` overlay. It verifies
the SDK runtime identity during handshake. The runtime and composition are
tier-3 environment choices: `DEEPSEEK_EXECUTABLE` always, and
`DEEPSEEK_CORDIS_CONFIG` in custom mode. Argv is backend-built with no shell.

AgentRoom pins `DSH_HOME` to `STATE_DIR/deepseek/home` and empties the profile
and home-level patch layers on every launch, so an operator's `~/.dsh` profiles,
patches, credentials, and `.env` do not reach the graph. The child's cwd is
that home, never a workspace, because the launcher loads a `.env` from its cwd
into the child's environment. A workspace `.env` therefore cannot add values,
and AgentRoom's own `.env` with `AUTH_TOKEN` cannot either.

AgentRoom cannot inspect the composition's sandbox. Upstream profiles include
both `danger-full-access` and workspace-write graphs, so DeepSeek is treated
as `bypassPermissions`-class. The tier-2 `permissionMode` is passed through to
the composition's own vocabulary and is not claimed as a backend-enforced enum.
There is no protocol approval callback.

`DEEPSEEK_COMPOSITION_MODE=managed` is an explicit local tier-3 opt-in. The
backend generates a fixed v2 graph with workspace-write policy, sandbox file
and shell services, background shell jobs and in-process subagents (see
[Background tasks](#background-tasks)), no workspace context or skill discovery, no DeepSeek session-log upload, and state-rooted JSONL
persistence. Its rows name packages by bare name, which the launcher resolves
from its own installation; custom YAML is not executed during generation or
merged into that graph. Installed runtime code remains trusted. Generation
contains environment variable references rather than credentials, uses private
immutable files, and refreshes the absolute plugin path after relocation. Existing
custom graphs remain unchanged. Managed policy does not prove containment or
change the bypass-permission classification.

A provider connection test is an authenticated explicit mutation. Its generated
graph has no tools, uses a temporary scratch root and bounded prompt/token budget,
and returns a fixed safe summary rather than provider errors or credentials.
Passive readiness performs no model prompt. API details belong to
[the capabilities contract](../api/API.md#coding-agent-capabilities).

The backend pins `DSH_CWD` to the registered workspace and
`DSH_SESSION_ROOT` under `STATE_DIR`, preventing the common relative persistence
default from dirtying the workspace. Managed subagents run inside the runtime
under the same workspace-write policy and tools as the session. Custom graphs
may start subagents and other processes that inherit its environment.
AgentRoom lists the jobs and subagents the runtime reports on its wire, and
can stop them only when the graph mounts the AgentRoom plugin. It does not
contain them. The wire has `session/resume`, but AgentRoom has not proven it
across a crash and does not call it, so the child stays resident while idle and
the session becomes uncontinuable after cancellation or loss.
Shutdown, EOF, `SIGTERM`, and `SIGKILL` form a bounded teardown ladder;
cancellation skips graceful drain so stopped work cannot finish in the
background.

### Cursor

Cursor's tier-2 `sandbox` defaults true. Measured behavior, not the vendor
description, is authoritative for this release: writes outside the workspace
and network DNS failed, writes inside the workspace and `/private/tmp`
succeeded, and reads from the operator's home directory succeeded. The sandbox
bounds writes and egress, not reads. Workspace `.cursor/sandbox.json` can widen
network egress and AgentRoom cannot pin it. With sandbox off, Cursor is
`bypassPermissions`-class.

Cursor has no interactive approval callback. Tier-2 `autoReview`, default
false, can deny calls but does not widen permissions. Tier-2
`loadWorkspaceSettings`, default true, loads workspace `AGENTS.md`, Cursor
rules, hooks, MCP servers, and skills from `.cursor`, `.agents`, `.claude`, and
`.codex`. Hooks and MCP servers execute within the turn. Off passes
`settingSources: []`; capability discovery always does the same.

The SDK runs in a backend-spawned Node host child. Its cwd is the registered
workspace and its environment is the operator environment minus `AUTH_TOKEN`.
The SDK's shell children inherit that environment. Agent state is pinned under
`STATE_DIR/cursor/agents`.

Billing uses `CURSOR_API_KEY` when supplied, otherwise the SDK sign-in file at
`~/.cursor/sdk/auth.json`. The key, backend URL, and sign-in file are tier 3 and
never returned or logged. The macOS readiness probe checks file existence only.
SDK logout deletes the file but does not revoke the key. A paid Cursor plan is
required. The SDK emits Cursor telemetry with no opt-out exposed by the bundled
version; model inference leaves the Mac. Subagents run inside the host and are
not independently bounded.

Turn model, effort, and fast-mode values are mapped only from the selected
model's declared vocabulary. No free client string is passed to the SDK. Other
runner provider secrets remain visible in bundled runner environments; per-
runner secret isolation is future hardening.

### External ACP adapters

External ACP v1 support is gated by default-off `ACP_ADAPTERS_ENABLED`.
Definitions come from the tier-3 `ACP_ADAPTERS` JSON list. If the gate is off,
nothing is parsed or registered. A malformed list is dropped whole.

Each executable path must be absolute, non-symlink, regular, executable, and
realpath-canonicalized before spawn. Arguments are fixed by the operator's
definition; there is no shell. The child receives only `PATH`, `HOME`,
`TMPDIR`, locale and user identity, plus explicitly granted credential names.
`AUTH_TOKEN` cannot be granted.

Adapter ids use `acp_*` and cannot shadow built-ins. Derived settings prefixes
are compared explicitly against every built-in and configured adapter; any
collision rejects the whole set before registration.

The stdio client caps frames at 1 MiB, nesting depth at 64, stdout volume, and
the retained stderr tail. Handshake, turn, cancel, and shutdown have deadlines.
A transport breach kills the child with a bounded `SIGTERM` then `SIGKILL`
ladder. Every message is schema-validated.

Only agents advertising `session/resume` or `loadSession` are admitted. Replay
updates from `loadSession` are suppressed because AgentRoom already holds the
transcript. AgentRoom advertises no ACP filesystem or terminal capability and
refuses those calls. ACP absolute-path writes lack the workspace API's path and
optimistic-lock guarantees.

Permission policy is a tier-2 per-adapter setting: default `reject`, `ask`, or
`auto_allow`. Every result selects an option the agent offered. Agent
`configOptions` in the `model` and `thought_level` categories may become bounded
turn controls. `model_config` is not misrepresented as speed. `mode` is always
dropped because it can widen the agent's sandbox outside tier-2 administration.

Images are delivered only after that child explicitly advertises
`promptCapabilities.image: true`. Unknown or inconsistent capability state does
not let another child decide. Accepted images are inlined and capped at 16 MiB
total decoded bytes per prompt, in addition to upload bounds.

## Workspace files

Registration accepts existing absolute directories and stores metadata under
`STATE_DIR`, never inside a selected folder. Unregistering does not delete the
folder.

Reads and mutations accept workspace-relative paths. Paths reject NUL, absolute
forms, and `..`; realpath containment is checked at the point of use. Symlink
leaves and escaping intermediate symlinks are refused. Secret-named paths,
generated directories, hidden metadata such as `.DS_Store`, and internal
`.agentroom-tmp` staging names are excluded consistently.

The generic workspace API permits seven mutations:

1. text-file PUT;
2. regular-file DELETE;
3. one-level directory POST;
4. same-parent rename;
5. same-workspace move;
6. same-workspace copy;
7. recursive directory DELETE.

The sketch API additionally permits publication of validated `.sketch.json`
documents, capped at 2 MiB after formatting. This bounded writer does not widen
generic text PUT or accept arbitrary bytes.

All are bearer-gated when configured. They use `node:fs`, not a shell or Git.
Events carry relative paths, types, counts, and byte counts, never file content.
Mutations intentionally dirty the working tree and can race a running agent
turn; optimistic tokens narrow but do not eliminate filesystem races.

Text PUT accepts UTF-8 without NUL, capped at 256 KiB. An overwrite requires a
matching `baseModifiedAt`; no token means create-only. Stale or missing targets
return `409`. Publication is an exclusive sibling temporary file followed by
rename. File DELETE accepts a regular file only and always requires the token.

Directory POST creates one empty directory under an existing parent. It is the
only mutation without an optimistic token because it refuses any occupied name
and replaces nothing. It is non-recursive. Entry names are trimmed single path
components no longer than 255 UTF-8 bytes.

Rename and move require `baseModifiedAt`, accept regular files and directories,
and never overwrite. Rename cannot change the parent. Move stays within the
registered workspace, refuses cross-filesystem moves and a directory moved
into its own subtree, and uses the same no-overwrite implementation. A genuine
same-entry or same-name request is an idempotent no-op; case-only rename is
allowed only for the same inode.

Copy inventories and rechecks the source, stages beside the destination, and
publishes only a complete result. It requires `baseModifiedAt`, follows no
symlinks, and caps every source at 20,000 entries and 1 GiB. Open file handles
are checked for inode, size, and mtime stability. Collision policy defaults to
`fail`; `keep_both` tries the bounded suffix ladder `-2` through `-5`.

Recursive directory DELETE refuses the workspace root. It requires the selected
directory's token and preflights the full tree before removal. Symlinks,
protected names, sockets, devices, unsupported types, more than 20,000 entries,
or more than 1 GiB of regular-file data fail before deletion. It is symlink-safe
but not a transactional snapshot against concurrent regular-file changes.

The backend watches every registered workspace root so that file changes
made outside AgentRoom reach clients. It holds one non-persistent recursive
directory watch per registered workspace, bounded by the registered set. The
watch reads change notifications only, never file content, and discards any
change whose relative path has a segment the tree read hides, so secret names,
`.git`, generated directories, and staging names never publish. Git status
changes that leave the worktree alone come from the HEAD watch described under
[Git operations](#git-operations). The resulting `workspace_files_changed`
event names the workspace only, never a path, and never reaches durable audit,
because AgentRoom did not make the change. Its timing and delivery are in
[API.md](../api/API.md#broadcast-websocket). A watch closes when its workspace
is unregistered, when it errors, or when the 60-second pass finds its root gone
or replaced. The same pass retries workspaces without a watch. A watch that
fails to open or breaks is logged once, and again only after it has reopened.

### File index, search, preview, media, and skills

The file index and literal content search share one filtered enumeration. Git
workspaces use fixed `git ls-files -z --cached --others --exclude-standard`;
others use a bounded non-symlink-following walk. Every Git result is re-filtered
and every indexed path is realpath-checked again before use.

Search compiles no caller-supplied regular expression. Query is a literal
substring with case and whole-word modifiers. Include globs use a linear
matcher. Bounds are 20,000 indexed paths, 200 index results per request with a
default of 50, 2,000 searched files, 20 matches per file, 500 total matches,
256 KiB per file, 3 seconds wall time, and 200 characters per preview. Partial
results set `truncated`. Fixed Git commands share a 16 MiB stdout ceiling.

File preview and HEAD-baseline reads reject binary or NUL content and cap text
at 256 KiB. An over-cap HEAD blob returns metadata without partial content.
The baseline uses fixed `git cat-file` and scopes `HEAD:./<path>` to the
registered directory.

The media read is a separate authenticated content route for PNG/JPEG/WebP,
PDF, and USDZ with no application-level file-size cap. Suffix and signature
must agree. It copies a private disk-backed snapshot using a 64 KiB buffer,
reading no more than the original size plus one byte to detect growth. It
admits two operations process-wide through response streaming, follows no leaf
symlink, and checks the opened file's inode, size, and mtime before and after reading. Parent
and final realpaths are containment-checked again before bytes are returned.
Resolved paths also pass the protected-name filter, so a contained directory
symlink cannot expose a hidden directory. Nonblocking leaf opening prevents a
concurrent replacement with a FIFO from holding a read slot indefinitely.
These checks reject races AgentRoom observes; they do not create an atomic
snapshot of a workspace that another process can mutate concurrently.
The validated temporary snapshot is streamed only after these checks pass. Its
file is unlinked immediately; success, failure, and cancellation close the
handle and release its disk space. Available temporary disk space limits large
previews; encoded file sizes are no longer bounded by AgentRoom.

`mediaKind` in tree/index responses is only a suffix hint and does not add a
file to prompt context. USDZ bytes are served only through the same authenticated
media read. Its ZIP signature check identifies the container, not the validity
or safety of package contents. AgentRoom does not extract USDZ or pass workspace
models to its in-process RealityKit importer: that importer has no enforceable
package-only dependency resolver.

An explicit View in 3D action hands a downloaded local snapshot to the system
Quick Look application through `PreviewApplication`, with editing disabled.
Only that local file URL is handed off, never a backend URL or bearer token.
Quick Look owns parsing, dependency resolution, rendering, and its system
controls in a separate process. This boundary relies on platform isolation;
AgentRoom does not claim package-only resolution, deny network access inside
Quick Look, or impose limits on the system renderer's decoded model memory.
The original workspace file is never written back by the preview. Disconnect
requests closure of owned preview sessions and removes their temporary copies.

Skill discovery scans only descriptor-owned workspace directories. It follows
no escaping symlink and reads only `SKILL.md` frontmatter name and description,
never the body or executable content. Discovery mirrors the runner's workspace-
settings gate and emits no event or audit entry.

## Git operations

History, commit detail, and historical file comparisons are authenticated reads
through the same fixed Git executor. Ref selectors must match the returned
local/remote branch catalog and are pinned to full commit ids before traversal.
Explicit commit ids must name commits reachable from HEAD or those branch
namespaces. Replace objects, signature display, external diff, text conversion,
interactive prompts, and lazy fetching are disabled for these reads.

History exposes repository-wide commit/ref metadata, including for a workspace
registered as a repository subdirectory. File detail and both diff sides stay
inside the registered subtree. NUL-delimited tree entries supply literal paths
and blob ids; every path passes the secret/generated filter. Symlink and
submodule modes are refused before content reads. The backend reads immutable
tree blobs without following working-tree symlinks. Each UTF-8 side is capped
at 256 KiB and binary or partial content is refused. Command failures return
fixed error text, never stdout, stderr, or committed content. Reads publish no
events or audit content. Wire limits and partial-history flags are defined in
[Git history](../api/API.md#git-history-and-historical-diffs).

Git status is read-only, bearer-gated when configured, and capped at 200 changed
file summaries. Branch switch accepts an existing local branch only, uses fixed
`git switch`, and refuses a dirty workspace.

Turn start reads the current branch with a fixed `git branch --show-current`
to record it on the session, and never switches branches. A turn runs on
whatever branch the checkout is on. Turn settlement reads the HEAD commit and
the files changed between the turn-start commit and that HEAD commit through
fixed read-only argv. The range read uses only the two full commit ids the backend itself read,
checked as such. When the turn started on an unborn branch, Git's fixed
empty-tree id for the repository's hash format stands in for the first. The
read ends with `--` so no path is parsed as a revision, disables
external diff and text conversion, and uses `--relative` to stay inside the
registered subtree. These reads publish only the bounded file summary
already described for
[`coding_diff_updated`](../api/API.md#broadcast-websocket). The only switch a
session makes is the one a client asks for by naming a branch on session create,
which follows the branch-switch rules below.

The backend watches HEAD for every registered repository so that a branch
change made outside AgentRoom reaches clients. It holds one non-persistent,
non-recursive directory watch per distinct git dir, which every workspace
registered inside one checkout shares. The git dir comes from a fixed
`git rev-parse --absolute-git-dir` read, and for a
linked worktree or submodule it sits outside the registered workspace. The
watch reads change notifications only, never file content. An entry named
exactly `HEAD` starts a branch check: each burst ends in one fixed
`git branch --show-current` read and, when the branch moved, the fixed snapshot
read every workspace refresh already runs. The resulting event carries the
branch name only. An entry named `index`, `HEAD`, `HEAD.lock`, or `ORIG_HEAD`
publishes a path-free `workspace_files_changed` for each workspace in the
checkout, so a stage, commit, or reset made in a terminal refreshes Git status.
The watch counts no other lock file, because a `git status` run with optional
locks takes `index.lock` without changing the index. The backend's own Git
reads run with `GIT_OPTIONAL_LOCKS=0` and write none of these entries, so they
publish nothing. Observed changes are not written to durable audit, because
AgentRoom did not make them. The number of
watches is bounded by the registered repositories. A watch closes when its last
workspace is unregistered or its git dir disappears. A 60-second pass also
closes a watch whose git dir was replaced, as by a re-clone, and retries
workspaces that have no watch.

The only mutating Git operations the workspace routes run are stage, unstage,
discard, commit, fetch, fast-forward-only pull, push, and branch create. They are bearer-gated fixed argv
calls through `execFile`, never a shell. Callers cannot supply flags, remotes,
refs, or refspecs. Amend, reset, rebase, cherry-pick, tag, remote mutation, and
forced push are not exposed.

Child threads add five more, which only the backend's child-thread service
runs: worktree add, worktree remove, branch delete, fast-forward merge, and
update from parent. The backend mints every branch (`agentroom/<slug>-<hex>`),
worktree path (under `WORKSPACE_ROOT/worktrees/<parentWorkspaceId>`)
and base commit (a full id read from the parent's HEAD). It checks those
shapes again before each command, so none is caller text. Worktree add takes
`-b` with a new branch. Worktree remove never passes `--force`, so Git
refuses a worktree holding modified or untracked files. Branch delete uses
`-d` only, so Git keeps a branch HEAD does not contain and reports it kept.
The fast-forward runs `merge --ff-only` in the parent checkout, on whatever
branch it is on, and merges only the branch recorded on a registered child of
that workspace. Update runs `merge --no-ff --no-edit` of the parent's current
branch in the child's worktree, refuses a detached parent, and runs
`merge --abort` at once on a conflict, so it never leaves a conflicted tree.
Both merges refuse a child with uncommitted changes, and a child whose
`git rev-parse --git-common-dir` no longer matches the parent's. Merge hooks
run, as commit hooks do. The `managed_worktree` workspace kind that marks a
child's workspace cannot be claimed through the public register route, and a
client re-registering the path keeps the kind and its worktree record.

Every client path passes the workspace secret/generated filter. Explicit unsafe
paths return `415`; stage-all enumerates the uncapped changed set, filters it,
and sends literal pathspecs in bounded batches. It never runs `git add -A`.
Explicit stage and unstage require exact changed-file entries, not directories.
Commit validates the repository's complete staged set and refuses paths outside
the registered workspace or inside protected names.

Discard is destructive, names every path, and has no discard-all form. Remote
operations disable terminal prompts and use SSH batch mode while retaining
normal credential helpers. Their configurable default timeout is 120 seconds.
Git error text has URL userinfo stripped and is secret-redacted. Commit hooks
are intentionally allowed and run under the local command timeout, so committing
trusts workspace hook configuration.

Operation events and audit contain operation, ids, counts, result branch, and
commit only. They contain no file content, path list, remote URL, or credential.
Git index locking prevents corruption but cannot prevent a commit interleaving
with a running unsandboxed agent turn.

## Child threads

A child thread is a session with a `parent`, working in a linked worktree on a
branch the backend minted. The person creates, lands, updates and closes one
from the parent thread through the routes described in
[Child threads](../api/API.md#child-threads). The parent's agent can start,
read, message and stop its own children through the
[parent agent tools](../api/API.md#parent-agent-tools).

- **Separation, not containment.** A worktree keeps one agent's files apart
  from another's. It does not contain the agent. A child runs with its
  runner's full authority on the Mac, the same as any thread, and its
  sandbox, where the runner has one, is rooted at the child's workspace.
- **Where the files go.** Worktrees live under
  `WORKSPACE_ROOT/worktrees/<parentWorkspaceId>/`, AgentRoom's own folder.
  In the person's selected folder AgentRoom writes only what Git itself
  records in `.git`: the worktree's metadata under `.git/worktrees/` and the
  new branch ref. The child's workspace is registered with the
  `managed_worktree` kind, which the public register route refuses, and gets
  its own HEAD watch because the service publishes `workspace_registered`
  itself.
- **Git operations.** Create runs only `worktree add -b` with the minted
  branch, path and base commit (see [Git operations](#git-operations)). A
  create that fails after that undoes its own steps: it deletes the session,
  unregisters the workspace, runs `worktree remove` without `--force`, and
  deletes the branch with `-d`. A rollback step that fails is logged and the
  rest still run.
- **Landing is a person's fast-forward.** Land runs `merge --ff-only` of the
  child's minted branch in the parent checkout, so it adds the child's
  commits and never writes a merge commit on the parent. Update from parent
  runs `merge --no-ff --no-edit` of the parent's current branch in the child
  worktree, outside any runner sandbox, and runs `merge --abort` on a
  conflict, so AgentRoom never leaves a conflicted tree. Both take only the
  branch from the child's worktree record, after checking that the worktree
  still shares the parent's Git common dir. Both refuse a running or dirty
  child. Merge hooks run, as commit hooks do. Land, Update and Close are
  routes only: no AgentRoom tool reaches them. A parent's agent could still
  run `git merge` with its own shell authority in the parent checkout; the
  rule keeps the person's view of landing in one place and protects nothing
  beyond that.
- **Closing never destroys work.** Close refuses a running child, a child
  whose runner still runs background work, and a worktree with tracked
  changes or untracked files. It runs `worktree remove` without `--force`,
  unregisters the workspace, and deletes the branch only with `branch -d`,
  which keeps an unmerged branch and its commits. A kept branch is reported
  to the person, not removed. A worktree Git no longer records counts as
  removed, so a Close that stopped part way finishes; AgentRoom never deletes
  a folder itself. Close keeps the session record and transcript, so a closed
  child stays readable from its parent.
- **Land never moves a detached HEAD.** Land refuses a parent checkout that
  is not on a branch. Fast-forwarding a detached HEAD would leave it the only
  holder of the child's commits, and Close's `branch -d` would then delete the
  child's branch, so a later switch would strand those commits in the reflog.
- **Merges never leave a half-done tree.** Update aborts any merge Git
  recorded, whether a conflict or a merge hook stopped it. A merge stopped
  before Git recorded it, such as by a timeout, can leave changes in the
  worktree, which was clean before; Update then refuses with
  `update_interrupted`, and the person discards them in the change review.
  AgentRoom resets nothing itself.
- **Nothing else removes a child.** Deleting an open child's session or
  unregistering its workspace refuses with `409`, and so do deleting a parent
  session or unregistering a parent workspace while an open child depends on
  it. Every child stays reachable from a parent until someone closes it.
- **A child's worktree keeps its branch.** The branch switch and branch
  create routes refuse an open child's workspace with `409 child_workspace`.
  Land and Update work only while the worktree is on the child's minted
  branch, so a switch would strand the child until someone switched it back.
  The guard covers AgentRoom's routes only: an agent or a person running
  `git switch` in the worktree is not stopped, and Land then refuses with
  `child_not_linked`.
- **No posture from the request.** The create route and the start tool
  accept a title, a task and a runner, nothing else; the tool adds a reason.
  A child on the parent's runner takes the parent's model settings. A child
  on another runner gets that runner's defaults. A runner whose descriptor
  lacks the `children` tool capability, such as an external ACP adapter,
  cannot run a child. A child cannot have children, and its turns bind no
  child tools.
- **Parent agent tools.** A tool finds a child only when the child's
  `parent.sessionId` is the calling session, so one thread's agent cannot
  read, message or stop another thread's children. The tools can start a
  child, list and read children, send an idle child a follow-up and stop a
  running turn. None answers a child's permission or question, and none
  lands, updates or closes a child. Each start and each message is a model
  call nobody typed, and so is the wake the child's report then opens. The
  caps bound starts, and a busy child refuses a message rather than queueing
  it.
- **Whose idea a child is.** By default the start tool makes an `offer`:
  before anything exists, AgentRoom asks the person one clarifying question
  with a set per task. Each set's header is `Worktree?`, and its prompt is
  `The agent wants to hand "<title>" to a new child thread. It would work in
  its own worktree, on a new branch from commit <short commit>, without this
  thread's uncommitted changes. The agent's reason: <reason>`. The person
  picks **New worktree thread** or **Do it here**. Only the first creates a
  child. A timeout, a withdrawn question, a turn that ended, or questions
  turned off create nothing. The card is direction, not authorization: it is
  an ordinary clarifying question, its answer changes no posture, and
  answering it grants the agent nothing beyond the child it names. The title
  and reason are the agent's own words, so the card shows what the agent
  claims, not what the task will do. `initiation: "person_asked"` skips the
  card on the agent's own reading of the person's message. A wrong reading
  costs one unwanted child, which the caps bound and Close removes; it gains
  the agent no authority it lacked. `person_asked` is refused in any turn
  the person did not start, such as a report-back wake, so a child's report
  cannot make its parent start children without a person. An `offer` from a
  wake still asks the person.
- **Spend.** Every child starts a turn at once, a model call with the
  child's runner, and every settled child turn can wake the parent, a model
  call with the parent's runner. Nobody typed either. At most 4 children are
  open per parent and 8 across the backend. Creates run one at a time, so
  concurrent requests cannot pass the caps together. At most three
  `child_report` wakes run in a row before reports wait for a person's turn
  on the parent, and a parent that cannot continue gets none. Turns a runner
  starts itself are outside that count, because AgentRoom cannot hold them
  back. Nothing bounds a single child's turn length beyond what its runner
  does.
- **Report-back wakes.** A wake binds AgentRoom tools as a person's turn does,
  unlike a turn the runner starts after background work. Its system message
  carries the child's title, branch, Git counts and last message. That last
  message is model-authored, passes through `util/redactSecrets` and is capped
  at 2,000 characters. A child that read hostile repository content can pass
  instructions to its parent this way. A wake gives the parent no authority
  it lacked: it runs with the parent's own posture, and no tool answers a
  child's permission or lands, updates or closes a child. Reports held back
  by the wake budget enter the person's next prompt on the parent the same
  way. Waiting reports live in memory only.
- **Close, Land, Update and late turns.** While Close runs its Git calls, a
  turn sent to the child refuses with `child_closing`, so no agent starts work
  in a worktree being removed; while Land or Update runs, with
  `child_merging`. A turn whose start was already under way when Close
  finished refuses with `child_closed`, because the check runs again after the
  start's awaits.
- **What the parent sees.** The list route is a session-content read behind
  the bearer token. A summary carries counts, never a path or file content:
  the diff read returns raw paths that have not passed the
  secret/generated filter, so the summary keeps only the totals. The child's
  last message passes through `util/redactSecrets` and is capped at 2,000
  characters. `agent_child_changed` carries ids, the change and how the
  child was started, and is written to durable audit. The read tool's file
  list drops every path with a segment the file tree hides, secret names and
  generated folders alike, and shows no content. Its transcript tail is
  secret-redacted and capped at 32 Ki characters. Like a report, it is
  model-authored text that can carry instructions a child picked up from
  hostile repository content; the standing instruction tells the parent to
  treat it as work output.
- **Git metadata outside the workspace.** A linked worktree's index, HEAD and
  objects live in the parent repository's `.git`, and a commit in the child
  writes there. AgentRoom widens no runner's write roots to reach it: for
  Codex it would not lift the refusal, and for the others it would open the
  parent's whole Git directory, hooks included. A child whose runner cannot
  commit is told to leave its changes in place, and the person commits them
  through the existing commit route. One runner widens its own: Cursor SDK
  1.0.28, sandbox on, adds a linked worktree's Git common dir to its
  writable paths and write-protects that directory's hooks, `config` and
  `commondir`. A Cursor child can therefore commit, including into the
  parent repository's object store and refs, but cannot add a hook or change
  the repository config. Checked on 2026-11-01 against the SDK's sandbox
  helper with the policy its source builds, not in a live turn. The managed
  DeepSeek graph refuses a commit from a linked worktree, as Codex does.
- **Codex trust entries.** Every Codex `thread/start` durably trusts its cwd
  in `~/.codex/config.toml` (see
  [Codex workspace configuration](#codex-workspace-configuration-and-network)).
  Each child worktree on Codex adds one entry. AgentRoom does not remove it,
  since editing the person's Codex config is out of scope.
- **Workspace configuration.** A worktree holds the committed `.claude`,
  `.codex` and `.agents` files, so the same registration trust applies as for
  the parent. Ignored files such as `.claude/settings.local.json` and `.env`
  are absent. Claude Code's `CLAUDE.md` ancestor walk starts from the
  worktree, so it climbs through `WORKSPACE_ROOT` rather than the folders
  above the person's checkout.
- **Broadcast volume.** `/api/events` is unfiltered, so every child's deltas
  reach every client. The caps keep that bounded, and backpressure already
  drops deltas first.

## Terminal

The PTY is the only client-facing arbitrary shell surface. `TERMINAL_ENABLED`
is tier 2, defaults false, and removes the WebSocket route entirely while off.
When enabled, the socket authenticates before spawn and starts an unsandboxed
login shell in the realpath of a registered workspace. The shell can `cd`
elsewhere; the starting directory is not a sandbox.

`TERMINAL_MAX_SESSIONS` defaults to 8 and is schema-bounded from 1 to 64 across
the process. Creation reserves a slot before asynchronous lookup. Sessions are
idle-reaped after 30 minutes, resize is clamped, inbound frames are capped, PTY
output is flow-controlled, and socket close, idle reap, or backend shutdown
sends `SIGTERM`.

Input and output exist only on the live socket and are never logged or
persisted. Lifecycle events and audit store ids, workspace identity, exit code,
and duration only. The shell inherits the operator environment plus
`TERM=xterm-256color`, minus `AUTH_TOKEN`. `TERMINAL_SHELL` remains tier 3.

## Feedback harness

The feedback harness is not a shell API. It exposes only fixed visionOS
XcodeGen, build, and targeted-test templates declared by the backend profile.
Every request names a registered AgentRoom workspace, session, and turn. The
backend resolves the fixed project path inside that workspace and refuses an
escape, unregistered root, unknown action, or caller-supplied command fragment.

Output, duration, and exit state are bounded and stream as canonical tool
activity attributed to the runner pinned to the supplied session. The caller
cannot choose that attribution. Harness execution adds no general argv,
environment, cwd, or filesystem surface.

## Editor surfaces

### Language catalog

The editor catalog contains app-global data, never workspace files. It serves
manifest-referenced `.json` only, never `.js` or WASM. Reads are bearer-
gated when configured. `LANGUAGE_CATALOG_ENABLED` gates the surface and defaults
on. The root is the catalog bundled with the backend, loaded once at startup; a
catalog that is absent or rejected returns 404 and clients use bundled assets.

A generation is accepted only after all paths, hashes, sizes, language claims,
grammar relationships, theme maps, and JSON depth validate. Required caps are
256 languages, 4,096 claims with at most 64 per language, 256 primary and 512
auxiliary grammars, dependency depth 8, 2 MiB per grammar, 64 KiB per
language configuration, 32 MiB aggregate bytes, and JSON depth 32. Schema-2
injection graphs must be acyclic; each grammar may name at most 128 external
scopes. Accepted bytes are pinned in memory.

No route reloads or replaces the catalog at runtime. Maintainer grammar imports
use pinned HTTPS sources, preserve provenance and licenses, validate data,
execute nothing fetched, and sync one way into the backend catalog.

### Language services

`LANGUAGE_SERVICES_ENABLED` is tier 2, defaults false, and removes the workspace
WebSocket while off. The always-present registry read is probe-free and exposes
only identity, configuration, enablement, observed readiness, languages, and the
supported subset of completion, hover, definition, symbols, and semantic tokens.

Built-ins are SourceKit-LSP, pinned TypeScript Language Server 5.3.0 with
TypeScript 5.9.3, pinned Pyright 1.1.413, optional rust-analyzer 2026-08-31,
gopls 0.23.0, Eclipse JDT LS 1.61.0, Kotlin LSP 262.9593.0 alpha, and csharp-ls
0.27.0. Optional executable overrides are tier 3, absolute, regular,
executable, and non-symlink. AgentRoom does not search PATH for them. Arguments
and initialization are descriptor-fixed. TypeScript automatic type acquisition
is disabled. JDT data is backend-owned and removed when its process closes.

External descriptors require both the general gate and default-off
`EXTERNAL_LANGUAGE_SERVICES_ENABLED`. The tier-3
`LANGUAGE_SERVICE_ADAPTERS` document is capped at 64 KiB and 8 descriptors,
strictly validated, and dropped whole on any duplicate, conflict, or malformed
field. IDs use `external_lsp_*`; language ids cannot shadow built-ins. Commands
are admitted absolute non-symlink executables, argv is fixed, and the client
cannot select a descriptor or raw LSP method.

External children receive a small base environment plus at most 16 explicitly
granted uppercase names. Credential-shaped names, provider prefixes,
`AUTH_TOKEN`, and unset values are refused. Language services are not process
sandboxes: project loading can run build tools, plugins, macros, analyzers, or
networked dependency resolution. Only trusted projects should be opened.

The authenticated socket accepts a strict version-1 open, change, request,
cancel, and close protocol. It has no raw method, command, argv, environment,
HTML, or arbitrary JSON escape. Paths use the workspace bounds. Project-root
selection stops at the registered root, uses descriptor markers and priority,
and reports ambiguity. One socket generation leases one canonical file path,
including case aliases.

Host caps are 8 processes globally, 4 per workspace, 32 shadows per process,
256 KiB per shadow, and 32 MiB shadow text globally. LSP frames and queued child
stdin are each capped at 4 MiB; stderr at 64 KiB. Socket frames are capped at
384 KiB inbound and 2 MiB outbound, with 8-frame and 512 KiB operation/send
queues. Outstanding requests are capped at 16 per socket and 64 per process.
Initialize, feature, and shutdown deadlines are 20, 10, and 3 seconds. Changes
coalesce for 150 ms; idle children close after 10 minutes.

The process caps count a child until it has exited. At a cap, the host closes
the least recently used instance that has no documents and no outstanding
requests, waits for its child to exit (up to the shutdown deadline), and only
then starts the new one. It refuses with `process_limit` when no instance is
idle or closing. An instance that failed past its restart budget closes with
its last document.

Client versions increase strictly. Backend LSP versions continue across replay.
Non-monotonic input requires resync. Crash restart is capped at 3 in 5 minutes
and clears after 10 healthy minutes. Replay uses the latest bounded in-memory
draft, not disk. Stale, cancelled, or cross-generation results are dropped.

Results are normalized and bounded. Definitions remain inside the same
workspace. Completion commands, snippets, additional edits, and insert-replace
edits do not cross the boundary. Plain insertion text is separate and capped at
256 KiB. Documentation and diagnostics render as inert text. Servers may create
bounded work-progress tokens and answer fixed null workspace configuration;
apply-edit, commands, prompts, dynamic registration, and unknown requests get
JSON-RPC `-32601`. Buffer and server payloads are never logged or persisted.

### visionOS code editor

The editor is native TextKit 2 with no web view and runs no downloaded code.
TextMate grammars, language configurations and themes are JSON data, from the
app bundle or the backend catalog; the Swift tokenizer links Oniguruma and
compiles grammar patterns itself. A missing or rejected catalog asset falls back
to the bundled copy.

Find is literal, never a regex, and capped at 1,000 matches; the find bar shows
counts and ordinals. Edits save only through the bounded workspace PUT. The
read-only side-by-side diff has no extra write or network path.

## Attachments and artifacts

Turn context contains the original message, explicit bounded workspace paths,
and session-scoped attachment ids. The backend does no automatic file selection,
embedding, summarization, or arbitrary binary handoff.

Uploads accept PNG, JPEG, and WebP only. The backend validates signature and
type, hashes content, and stores it under `STATE_DIR`. Session deletion removes
its attachment storage. ACP prompts add the separate 16 MiB aggregate bound
described above.

The visionOS client gets images only from the system photo picker and the
system Files importer. Both run out of process and hand over just the items the
person selects. The app holds each security-scoped URL the importer returns
open only for the read, and the backend still validates every upload as above.
The app declares no photo-library usage and never reads the pasteboard for
attachments.

Live artifacts are line-start `<artifact kind="svg|mermaid">` regions in model
text, gated by `ARTIFACTS_ENABLED`, which defaults on. Unknown, malformed, or
inline tags remain ordinary text except an empty self-closing control tag. The
store is in memory, per session, capped at 64 KiB UTF-8 per artifact, and marks
code-point-safe truncation. Artifacts never enter the workspace.

Clients must sandbox model markup. visionOS renders SVG without JavaScript and
Mermaid with a bundled script in strict mode. Both use a hostless in-memory page,
a CSP with no default network source, data-only images, and navigation denial.
Mermaid source is passed as a JSON string, never interpolated into HTML. 3D
artifact kinds are unsupported, and so is model-authored HTML.

An MCP tool's own view (an `mcp_app` artifact) is the one kind that runs
third-party script. It is the HTML a tool's server serves for that tool, read
by the runner's CLI from a server the agent already dialed. The backend never
connects to the server or holds its credentials. The view's HTML and the
tool's result stay off `WS /api/events`. Only the bearer-checked artifacts read
returns them, because a result can carry private account data. visionOS runs
the view in an iframe with `sandbox="allow-scripts"` inside an AgentRoom shell
page. It has an opaque origin, a non-persistent data store, no form
submission, no top navigation and no new windows. Its CSP follows the MCP Apps
default: inline script and style, data images, and no network unless the
resource declares origins. Only bare `https` origins from `resourceDomains` and
`connectDomains` are admitted. Frames stay blocked. Navigation is limited to
the two documents the app serves. The native message handler lives in an
isolated content world that the view cannot reach. The view sees its own
call's input and result. AgentRoom grants it no `resources/read`,
`ui/message`, model-context update or link opening.

A view may call its own server's tools (`tools/call`) when its runner supports
it, which today is Claude Code only. The call runs on the server the agent's
CLI dialed, through the CLI's `mcp_call` control request, so the backend still
holds no server credentials. The backend takes the server from the stored
artifact, so a view cannot reach another server. It refuses a tool the server
hides from apps under SEP-1865 visibility, bounds arguments at 64 KiB and
results at 2 MiB, and audits every call with a digest of its arguments, never
the arguments or the result.

The CLI runs `mcp_call` with no permission check: `canUseTool` and
`PreToolUse` hooks never see it. The view's HTML is untrusted and reaches the
backend only through the client's bridge, so the client asks first. The first
call to each tool from a view shows a system alert that names the view, the
server and the tool, with Allow Once, Allow While Open and Don't Allow. Allow
While Open covers that tool from that view until the view closes; nothing
persists. A host without a store gives the view no caller, and the view stays
static. AgentRoom reaches `mcp_call` through the Agent SDK's private
`Query.request()`, because no published SDK exposes it. A backend test pins the
SDK versions that path was checked against, so an SDK bump fails the suite
until someone re-checks it.

## Spatial documents

`SCENE_ENGINE_ENABLED`, default on, gates the composed read, Mermaid import,
diagram edit, standing runner prompt contract, and per-turn diagram feedback.
Off removes the routes and prompt additions.

Scene and diagram bases plus sibling `*.human.json` layers are ordinary bounded
workspace files. The backend composes on each read and keeps no watcher or open-
scene registry. Human adjustments write through the existing optimistic file
PUT. Unknown roles and kinds degrade to generic primitives with bounded
warnings; strict schema and reference failures return bounded errors.

Scene documents cap entities at 64. Diagrams cap nodes at 64, edges at 128,
groups at 16, flows at 16 with 32 steps each, and optional version-3 descriptions
at 500 characters. Older schema versions remain valid. Collapsed groups,
hidden members, and stale overrides change only composed bounded data. Stale
overrides are reported and never deleted automatically.

Mermaid import is pure compute. It executes no Mermaid JavaScript, touches no
filesystem, and compiles no caller input as regex. Source is capped at 64 KiB;
line and schema caps apply, and losses produce bounded warnings. The response is
canonical diagram text that a client may create through the existing PUT.

Diagram edit is also pure compute. It accepts base text up to 256 KiB and at
most 32 typed operations, applies all or none, has no id-renaming operation, and
returns canonical text. The client writes with the base `modifiedAt`, so a
concurrent regeneration returns the PUT's `409`. Deletes report bounded
knock-on warnings.

Human-edit summaries observe only existing human `workspace_file_written`
events. They inspect at most 4 diagrams per turn, 8 ids per category, 16 tracked
diagrams per workspace, and 1,200 output characters. They contain ids and change
categories, not labels, descriptions, coordinates, or file text.

Render feedback uses a settled turn's existing diff attribution, reads at most
4 written diagrams, and stores bounded warnings or errors for the next accepted
turn. Both feedback channels are per-session, ordered, in memory, one-shot, and
released on session deletion. They add no route, event, audit, watcher, or
workspace scan. Concurrent human writes can inherit the existing turn-diff
attribution caveat.

The visionOS volume and mixed immersive space render the same composed document
through one native renderer. RealityKit `AnchorEntity` resolves surfaces;
AgentRoom opens no `ARKitSession`, asks for no world-sensing permission, and
receives no plane, mesh, hand, or room geometry. Fallback placement uses a
one-time head-relative anchor.

Scale preset and remembered document identity are device-local preferences.
The physical placement is not stored. Relaunch performs a new surface search.
No room data, preset, or memory reaches a workspace file, route, event, or
backend contract.

## Repository sketches

Repository sketches are ordinary workspace `.sketch.json` files, available
without a runner. Every read and mutation requires bearer auth when configured.
`repositorySketches: true` advertises the contract. No setting gates sketches.
`STATE_DIR` holds no geometry: `sketch-repository` keeps history and receipts,
and `sketch-index` keeps each workspace's list of sketches.

The dedicated writer accepts only core-validated documents and bounds the final
formatted UTF-8 bytes to 2 MiB. It enforces registered-workspace containment,
protected-name filtering, the suffix, regular-file identity, and symlink refusal
for all path components below the registered root. It creates no directories.
Creation prefers `docs/sketches` when present, otherwise root, and uses a bounded
create-only suffix ladder through `-5`. Atomic replacement uses an exclusive
sibling temporary file and rechecks identity at publication. An external process
can still race the final check, as with generic text PUT; this is not a universal
filesystem transaction. Generic PUT's 256 KiB limit is unchanged.

The repository document is the source of geometry. It contains no session or
turn ids, receipts, proposals, or undo journals, and no session record points
at it. Every request names the registered workspace and the relative path.
Session deletion, workspace unregistration, and startup never delete repository
geometry. Two things remove a saved repository document: explicit workspace
deletion, and the agent delete tool under the rules in
[Agent sketch tools](#agent-sketch-tools). An edit to a renamed or deleted
file is refused at its old path, never redirected to a guessed path.

`STATE_DIR/sketch-index/<sha256 of workspace id>.json` lists each workspace's
sketch files: path, title, sketch id, revision, object count, last change, last
actor kind, and the file's size, modification time, and inode. It holds no
geometry or text. Only the list route, which needs read auth, and a session's
own sketch tools read it, and an agent sees only its session's workspace. It
can locate a file from its sketch id, so a copied file's shared id is
ambiguous and the caller must name a path. Unregistering a workspace deletes
its index file and never its sketches. The index rebuilds from a scan, so
losing it loses nothing.

Edits to one repository file run one at a time, and creation holds a
workspace-wide lock while it probes names. Every edit requires revision plus a content
and file-identity token. Changed or missing files refuse edits without recreation
or merging. Unknown object kinds survive validation; unsupported versions remain
untouched. External replacement invalidates auxiliary undo history and reports
that reset. Reads always load geometry from the workspace, not auxiliary state.

`STATE_DIR/sketch-repository` retains bounded evaluator history and receipts for
the exact document version. A write intent precedes publication. After a crash,
recovery compares intended bytes, actual bytes, and the prior token. Ambiguous
outcomes refuse edits with `409 outcome_unknown` while permitting inspection.
An explicit token-checked history reset discards auxiliary recovery evidence,
never geometry. Failed persistence may follow publication; clients retry the
same request id rather than applying another gesture.

Repository content is human readable. Agents read and edit it through the
sketch tools below, and ordinary workspace tools can still read or modify
repository documents just as they can diagrams.

REST edits derive the human actor and reject caller-supplied authorship.
Repository requests accept no turn attribution. Agent edits arrive only
through a turn's tool binding, which supplies the agent actor, runner id, and
turn id; nothing in the tool arguments can set them. The core enforces geometry, batch, and history caps;
receipts retain 256 request ids. Retrying an evicted id returns
`409 outcome_unknown`, requiring inspection and a new request id.

Sketch document version 2 adds stroke styles, planar shapes, and text boxes.
Their fields, enums, and numeric bounds are defined once in
[Repository documents](../api/API.md#repository-documents). The trust rules for
them are:

- Every new field has a strict schema and a bound in the backend core. The
  evaluator counts patterned stroke segments and planar fill and outline
  segments against document-wide budgets, so a small document cannot demand
  unbounded mesh work. Transformed planar extents, including the visible
  outline, must stay inside the document cube.
- Opening a version-1 file never rewrites it. The first successful edit, undo,
  or redo writes version 2 under the normal revision and file-version checks.
  Valid undo history and receipts migrate. A history that cannot migrate stays
  intact, and edits refuse until an explicit reset, so nothing is silently
  dropped.
- A version-1 object whose unknown kind became a version-2 kind must match the
  version-2 definition. If it does not, the read fails and names the object,
  and the file is left unchanged.
- Older backends refuse version-2 files without changing them. Unknown kinds
  keep their raw fields, and a reader cannot edit a kind it does not know.
- Version 3 adds text box formatting and extruded text. The backend checks
  formatting against the text it describes, rejects a text change that does
  not carry its formatting, and caps extruded characters per box and per
  document, because extruded glyphs cost mesh work. Version-2 files and
  history migrate in memory the way version-1 files do, and version-2
  backends refuse version-3 files unchanged.
- Appearance and text edits use the same bounded commit, revision, receipt,
  and undo rules as geometry edits.
- `clear` removes every object in one transaction and refuses while any
  unknown-kind object is present, so it cannot discard content the backend
  cannot edit. Undo restores the cleared objects.

New `context.sketch` requests are refused before starting a turn; old
transcript metadata remains readable. The generic Cordis relay supplies no
bearer token or HTTP route authority to the child.

`/api/events` carries only metadata invalidation: `sketch_document_changed`
(ids, workspace-relative path, revision, transaction kind, actor kind, and for
an agent change its session and turn ids, durable in the audit log). Strokes,
labels, text, and captures never travel on the broadcast channel; clients
re-read through the authenticated workspace routes. Retired sketch tool names
remain redacted for older runtime events. There is no sketch WebSocket, shell
route, or public tool callback route.

### Agent sketch tools

Every built-in runner offers the sketch tools, with no setting to turn them
on, because agents can already write `.sketch.json` files with their own file
tools. The one exception is Codex on the `exec` protocol, which has no tool
channel and so gets no AgentRoom tools
([AgentRoom tools and dispatch](../engineering/RUNNERS.md#agentroom-tools-and-dispatch)). The tools add validation, history, and live updates, not new places to
write. They follow these rules:

- **One workspace.** A call resolves its sketch against the session's own
  registered workspace's index entries, and reaches the file through the same
  writer as the routes: containment, the suffix, protected names, symlink
  refusal, and no new directories. A path, id, or title that fails any of
  these, or names another workspace's file, is `unknown_sketch`.
- **Read-only posture.** Every tool that changes files (create, edit,
  history, rename, and delete) refuses when the runner's descriptor reports a
  read-only posture (a Codex `read-only` sandbox) and when it cannot report one
  at all, as on external ACP adapters. List and inspect stay available. DeepSeek reports `writable` in both composition modes. A managed
  graph always runs `workspace-write`. A custom graph may be read-only, but
  AgentRoom can't tell, and the backend writes the sketch file, so DeepSeek's
  own sandbox never sees the edit. That gap is accepted because a custom graph
  is already `bypassPermissions`-class.
- **No approval step.** Like plan tools, sketch tools run as backend callbacks.
  Under a posture that asks before the agent's own file edits (Claude Code
  `default`, a Codex approval policy other than `never`), a sketch edit still
  commits without asking. Every agent step is an ordinary undoable
  transaction, and undo is the review.
- **Live turns only.** A call from a turn that is no longer live gets the
  tool's unavailable text and changes nothing.
- **Confirmations.** Deleting a sketch file, and an edit that would empty a
  sketch, wait for the person's explicit yes; anything else refuses. The
  question is asked before any lock, so the person keeps drawing, and a sketch
  that changed meanwhile is refused rather than applied to objects the person
  never saw in the question. Deleting single objects asks nothing, and a
  cleared sketch can be undone. The question's content and the refusal codes
  are in [Sketch tools](../api/API.md#sketch-tools).
- **Own steps only.** An agent undoes or redoes only the newest step when its
  turn belongs to the calling session, checked under the file lock against
  the stored turns, so it holds across a restart. The person's undo stays
  global.
- **Rename and delete.** Both keep the writer's containment, suffix,
  protected-name, and symlink rules, and run under the workspace and file
  locks. Both refuse a file whose identity changed since the sketch index last
  read it, so a sketch changed outside AgentRoom since the agent's list is
  refused until a list re-reads it. Rename claims
  the new name create-only and moves the undo history with the file. Delete
  removes the file's auxiliary history, so recovery can never recreate it.
- **Concurrent edits.** An agent edit names the revision it read and is
  checked against later transactions like a person's. The backend remembers,
  in memory, the file version of each revision it showed a session, so an
  external write is refused rather than overwritten. After a restart the agent
  must inspect again before editing.
- **Privacy.** Agent commits publish only `sketch_document_changed`, never
  `workspace_file_written`, which the diagram tracker reads as a human write.
  Sketch geometry in tool arguments and results follows the catalog tool
  activity rule in [Thread plans](#thread-plans).

Raw file writes stay possible. An agent's own file tools can still create,
change, rename, or delete a `.sketch.json` file, which skips validation,
history, and the revision check. Blocking that would need per-path filtering of
every runner's file tools, which the runners do not offer consistently. The
standing instruction tells agents to use the sketch tools. The person's next
read reports the external change as a history reset, and the sketch index
records it with no last actor, through a settled turn's git diff or the next
scan.

## macOS supervision and updates

The app strips every AgentRoom-managed and descriptor-owned secret-tier variable
from its inherited environment, then injects only its configured values. Export
redaction checks all stored slot values, including values no current descriptor
knows. Other developer credentials in the wider environment remain inherited by
the backend and bundled runner children subject to their documented scrubs.

The Claude Code login probe asks Keychain only whether service
`Claude Code-credentials` exists. It requests no item data.

**Sign in to Claude** runs the CLI's own `auth login` in Terminal, so the
operator drives the OAuth flow and the CLI writes its own Keychain item. The
app fixes the arguments in its bundled descriptor, takes the executable only
from the Claude executable probe, and never reads the result. This is a
Mac-local launch of a fixed command, not a backend route, so it does not add a
shell channel. The backend's `claude_login` check reports only a status and a
fixed message, never the account email or organization.

**Sign in to Codex** and **Sign out of Codex** follow the same rule with
`codex login` and `codex logout`, taking the executable only from the Codex
executable probe. The Codex sign-in probe only stats `~/.codex/auth.json` and
never opens it. The backend's `codex_login` check comes from the app-server's
`account/read` with `refreshToken: false` and drops the account email and plan.

**Update in Terminal** and **Build in Terminal** repair a DeepSeek source
checkout the operator chose. Each is a fixed script bundled in the app. Only the
checkout path and the pinned revision are substituted, both single-quoted for
zsh. The update script runs `git fetch origin` against whatever remote that
checkout names, and only when the pinned commit is missing. Both scripts run
`pnpm install --frozen-lockfile`, which executes the checkout's own lifecycle
scripts, and `pnpm run build`. That is code from the checkout the operator
already chose to launch as the runner, run in a Terminal window they watch. It
is a Mac-local launch, not a backend route, so it adds no shell channel.

A sidecar may be adopted only when its recorded pid, kernel start time,
executable, port, and ownership of the listening TCP socket still match. An
unrecorded external backend is never signalled. Identity is rechecked immediately
before `SIGINT` or `SIGTERM`. Darwin cannot atomically bind that check to signal
delivery, leaving a narrow pid-reuse race. The expected-parent watchdog is armed
before asynchronous startup and exits an app-owned child if its launcher dies.
Crash restarts are capped.

Published updates use a compile-time `disabled`, `rc`, or `stable` channel.
Source and unsigned builds default disabled and contain no public key or feed.
Signed stable and exact RC builds use fixed feeds and a matched release-only
Ed25519 key, plus Developer ID signing, notarization, and stapling. Packaging
refuses inconsistent channel metadata.

The private RC workflow accepts a version and positive RC number, verifies the
fixed Release Please PR's current synthetic merge and generated-file-only diff,
stages the allowlisted public mirror, scans it, and publishes an immutable RC tag
without moving public `main`. Stable publication follows merging that PR.
Versioned assets are immutable; only the moving RC appcast can be replaced.
Release workflows share serialization. Stable publication verifies the uploaded
fixed feed byte for byte.

Sparkle uses its standard prompt and never installs silently. Enabled builds
check daily by HTTPS with `SUSendProfileInfo` false. Automatic checks default on
but can be disabled through Sparkle's user default; manual checks remain.
Existing updater-disabled installations require one manual install of the first
enabled stable build.

Before update relaunch, an app-owned backend receives a bounded `SIGINT` then
`SIGTERM` shutdown. If it remains alive, termination is cancelled and the
restart marker is cleared. The new app consumes a marker only for a backend that
was running; an intentionally stopped backend stays stopped. Updates do not
rewrite app support, Keychain, workspaces, settings, or durable sessions.

visionOS compatibility uses `GET /health.release` as the local authority and
blocks known-incompatible clients before protected reads. Missing metadata is
unverified, not compatible. Its optional public GitHub release lookup sends no
token or backend address, caches validated public metadata for 24 hours with
ETag revalidation, and cannot alter compatibility or install software.

## Known limitations and future hardening

- Authenticate the broadcast event WebSocket and consider the status/logs
  exposure that accompanies it.
- Add stronger per-runner process, filesystem, network, and secret isolation.
- Consider an active-turn guard for concurrent workspace and Git mutations.
- Add optimistic cross-process coordination for managed settings writes.
- Preserve explicit refusal and recovery semantics as runner protocols evolve.
