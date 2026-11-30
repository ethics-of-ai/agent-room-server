# macOS app

The macOS app is AgentRoom's local operator surface. It owns backend setup,
sidecar supervision, runner bootstrap, managed settings, workspace registration,
LAN pairing, diagnostics, and published app updates.
It does not run coding agents or Git commands directly.

Backend setup and recovery recipes are in
[Local Mac server](../operations/LOCAL_MAC_SERVER.md). Runner-specific setup is
in [DeepSeek Harness](../engineering/DEEPSEEK_HARNESS_RUNNER.md) and
[Cursor SDK](../engineering/CURSOR_SDK_RUNNER.md).

## Build requirements

Build with Xcode 27.0 or newer for the current SwiftUI overloads. The app keeps
Swift 5 language mode and a macOS 14 deployment floor; OS 27-only styles use
availability guards. Generate the project from `apps/macos/project.yml` with
XcodeGen. CI and public release select Xcode 27.0.

## Responsibilities

- Start, stop, restart, and health-check the bundled backend.
- Store `AUTH_TOKEN` and descriptor-owned bootstrap slots in Keychain.
- Edit `$AGENTROOM_HOME/config/settings.json` while the backend is running or
  stopped.
- Own the environment-only `REMOTE_SETTINGS_ADMIN` master switch.
- Register existing folders and request bounded branch switches through the API.
- Mirror backend sessions, transcripts, metrics, events, and active-turn cancel.
- Display pairing URLs and export secret-redacted diagnostics.
- Edit the local model catalog at `$AGENTROOM_HOME/config/models.json`.
- Run the source-controlled Sparkle update channel.

The Threads dashboard is read and control UI over backend sessions. It does not
create sessions, send turns, select context or model settings, upload
attachments, or execute a runner. It shows no turn suggestions, since it
cannot send the turn one would start.

## Dashboard and appearance

The main window uses native sidebar navigation for Overview, Threads, and
Diagnostics. Backend status stays in the sidebar footer. Overview puts status,
ownership, and one primary lifecycle action first. Secondary lifecycle actions
remain in the toolbar menu with the existing restart confirmation. Setup
readiness stays visible and expanded directly below status in every backend
state. App updates remain visible below readiness, ahead of pairing and
configuration.
Pairing and configuration use two columns when the detail content can fit two
320-point groups plus spacing, and stack below that width. Long values wrap and
remain selectable; pairing rows have individually labeled copy controls.

Settings uses a sidebar for Setup, Credentials, Runners, Models, Appearance,
and Advanced. It opens on Setup and keeps its selection while open.
The default size is 820 by 640 points with a 720 by 560 minimum. Existing grouped
forms retain offline editing, environment locks, pending restart, schema repair,
and Keychain masking behavior.

Appearance is an app-local, non-secret System, Light, or Dark preference. One
observable owner persists it in UserDefaults and applies it to the main window,
Settings, and menu bar panel. System supplies no color-scheme override, and an
unknown stored value falls back to System. The menu bar glyph remains a system
appearance-adaptive template image. Grouped content uses flat system backgrounds
and subtle borders. Increased contrast strengthens group outlines; optional
state transitions respect Reduce Motion.

## Backend launch

The app launches the compiled backend with app-support, bind, port, workspace,
catalog, expected-parent, bearer-token, and descriptor-owned bootstrap values.
Managed settings are deliberately not injected because an environment value
would lock the shared file.

The effective roots are:

```text
AGENTROOM_HOME=$HOME/Library/Application Support/AgentRoom
WORKSPACE_ROOT=$HOME/Developer/AgentRoom/Workspaces
HOST=0.0.0.0
```

The launch environment preserves the operator's PATH and adds common developer
locations. Before injection, the app strips all managed and descriptor-owned
secret-tier names it owns so a shell export cannot shadow Keychain or lock a
managed control. `CODEX_RUNNER_PROTOCOL` stays tier 3; the backend defaults it
to JSON-RPC and a deliberate `.env` override may select compatibility `exec`.

Development builds expect `apps/backend/dist/index.js`:

```bash
pnpm --filter @agentroom/backend build
```

## Sidecar ownership

Normal quit sends `SIGINT` and escalates to `SIGTERM`. The backend also receives
`AGENTROOM_EXIT_WITH_PARENT=true` and the app pid. Its watchdog checks before
asynchronous startup and exits when the expected parent disappears.

The app records pid, kernel start time, executable path, and port for each
successful launch. A later app process adopts that sidecar only if every field
still matches, that exact process owns the configured listening socket, and
health succeeds. Identity is checked again immediately before signalling.
Darwin still leaves a narrow pid-reuse race between check and signal; the
accepted residual is documented in
[Trust and safety](../safety/TRUST_AND_SAFETY.md#macos-supervision-and-updates).

An unrecorded backend, including an operator's `pnpm dev`, is shown as running
outside the app and is never adopted or stopped. Lifecycle buttons derive from
whether a supervised process exists, not health state alone, so a hung owned
process can still be stopped.

## Managed settings

The app and backend share the version-2, key-sorted managed settings file. The
app writes it directly so repair and configuration work while the backend is
stopped. Writes read, merge, validate, and publish atomically. A version-1 flat
file is read and migrates whole on the next change; unknown namespaces and
fields survive without being applied.

An invalid file receives an explicit reset offer. A newer schema does not: the
safe action is to upgrade the app, not destroy a posture authored by a newer
version. The Advanced pane can convert a current file to the old flat form for
downgrade. Conversion refuses a default runner unknown to the older build
instead of silently choosing another runner.

The backend's `$AGENTROOM_HOME/config/runners.json` gives the app a safe offline
runner identity and availability cache. Live `/api/runners` wins. An absent,
invalid, empty, or newer cache falls back to identities bundled into this app.

Environment-locked values render read-only. File values differing from a live
backend appear as pending and offer restart. Paired-client changes arrive as a
value-free `config_reloaded` event, after which the app rereads the API metadata
and file. The same event socket delivers `workspace_branch_changed`, after which
the app rereads `/api/workspaces`. A burst of branch events runs one refresh and
queues at most one more. These rereads write no diagnostic when they succeed, and
a failed one keeps the last registry snapshot so thread rows keep their branch.

The Advanced pane owns the spatial-engine preference, the
tier-2 terminal and language-service controls, plus `REMOTE_SETTINGS_ADMIN`.
The last remains an environment-only, default-off Mac decision. Paired clients
can change tier-1 preferences without it; they can change trust settings only
while it is on.

Sketches have no Mac setting. Supporting clients find repository sketches
through the `repositorySketches` capability.

The Runner pane's **Sandbox Codex turns** toggle owns `codexSandboxMode` alone.
On writes `workspace-write`; off clears the key so the backend's full-access
default applies. Any sandbox value other than `danger-full-access` reads as on.
It does not touch `codexWorkspaceNetworkAccess`, runner protocol, or arguments.
The one-time upgrade from the retired Git network toggle is described under
[Codex workspace configuration and network](../safety/TRUST_AND_SAFETY.md#codex-workspace-configuration-and-network).

## Runner bootstrap and readiness

Runner availability has two independent answers:

- This app checks local bootstrap prerequisites while the backend may be
  stopped.
- The backend reports observed runtime `ready` only after capability discovery
  spawned and handshook with a child.

Each bundled `RunnerBootstrapDescriptor` owns tier-3 slots, environment names,
and `executablePath`, `filePath`, `keychainPresence`, or `filePresence` probes.
Descriptors also form the launch-environment allowlist. They are bundled rather
than served because a remotely supplied executable or environment name would be
code execution by configuration.

Codex has a required executable path. Detection includes standalone installs,
package-manager installs, and ChatGPT's bundled Codex. Codex also has an
informational presence-only check for the `~/.codex/auth.json` file
`codex login` writes. It is informational because a Codex that keeps its
sign-in in the Keychain or under another `CODEX_HOME` writes no file there. The
backend's `codex_login` check is the proof once the backend runs. Claude Code has an
informational executable path because the SDK includes a CLI, plus a required
presence-only lookup for the `claude login` Keychain item. The lookup requests
no secret data. Presence cannot tell a live sign-in from an expired one, so the
backend's `claude_login` check is the proof once the backend runs.

The Claude descriptor declares a sign-in command. When the Keychain lookup
finds nothing or the backend reports `claude_login` as unavailable, Settings
offers **Sign in to Claude**. It writes a `.command` file that runs
`claude auth login` with the executable probe's resolved CLI, opens it in
Terminal, and then offers **Check again**, which reruns both checks. The file
is user-only, deletes itself when it runs, and quotes the path for zsh. With no
local CLI the row gives the command to run instead.

The Codex descriptor declares the same pair. **Sign in to Codex** runs
`codex login` with the Codex executable probe's resolved path, and it appears
when the auth file is missing or the backend reports `codex_login` as
unavailable. **Sign out of Codex** runs `codex logout` after a confirmation that
warns it signs out every `codex` CLI sharing `~/.codex`.

When the Keychain item exists and the backend has not reported `claude_login`
as unavailable, the row offers **Sign out of Claude** instead. A confirmation
warns that `claude auth logout` removes the Keychain item every `claude` CLI on
the Mac shares. The command runs in Terminal the same way, followed by
**Check again**. Both **Check again** and **Check with backend** read
capabilities with `refresh=true`, so the backend's discovery cache cannot hide a
sign-in or sign-out that just happened.

DeepSeek requires an executable, fixed arguments for Node, and a provider key.
Custom setup also requires a composition. The executable is the Harness `dsh`
launcher or the Node interpreter that runs its entrypoint; the backend appends
`--profile agentroom --patch <composition>` itself. The executable check looks
for `dsh` and replaces a saved `dsh-jsonrpc-agent`, which Harness no longer
ships. Local checks validate executable, Node entrypoint, and, in custom setup,
composition while the backend is stopped. They do not validate provider access.
The key is stored in Keychain and masked unless the operator reveals it. Its
row can also remove the stored key after a confirmation. A source checkout can
populate Node and the `apps/cli` entrypoint through **Use a source checkout**.
The chooser reads without executing, resolves paths, confines files to the
checkout, and rejects comma-containing entrypoints. It fills no composition,
and it selects **AgentRoom managed** unless a readable custom composition is
already stored. It also reads the checkout's `apps/cli/package.json`. A dsh
version older than the one the backend pins offers **Update in Terminal**. A
checkout that is unbuilt, or whose build predates its manifest, offers **Build
in Terminal**. Both open a fixed script in Terminal, the same way runner sign-in
does. The update script refuses a folder that is not a Git checkout and
uncommitted changes to tracked files. It runs `git fetch origin` only when the
pinned commit is missing, and stops if there is no `origin` remote. It then runs
`git checkout --detach <pinned revision>`. Both scripts then run
`pnpm install --frozen-lockfile` and `pnpm run build`. **Check again** walks the
same folder again. At launch, and on each run of the safe checks, the app
rechecks the checkout behind a saved `apps/cli` entrypoint without writing
anything. An entrypoint outside any checkout clears the checkout message. The Node entrypoint check
fails an entrypoint from another package, such as the removed
`dsh-sdk-jsonrpc-demo`, and an outdated or stale dsh build. It sits on the
Arguments row, and it shows no failure there while the checkout row already
offers the fix for that entrypoint's checkout. The composition row is hidden
while managed setup is selected. Full setup is in the
[DeepSeek guide](../engineering/DEEPSEEK_HARNESS_RUNNER.md).
The packaged backend includes the compiled AgentRoom Cordis-tools plugin; the
packaging script refuses a missing, non-regular, or symlinked plugin resource.
Select **AgentRoom managed** to generate the standard graph; it needs no
composition file. Custom is the default for existing configurations and runs
the operator's Cordis patch, whose `insert` rows form the whole graph. Review
it before launch. Custom tool compositions still need an explicit plugin entry.
The setup choice is bundled and Keychain-held, outside remotely managed
settings. Changes apply after backend restart.

Backend checks display runtime and optional-tool readiness separately, with
repair text and the session-continuation notice. The provider stays unverified
until an explicit **Test provider connection** action returns a response. The
button discloses possible API usage, disables while pending, and reports a safe
result. It sends no workspace files or tool requests.

Cursor has no bootstrap slot because its SDK is bundled and its default
credential file is SDK-owned. Its required `filePresence` probe stats
`~/.cursor/sdk/auth.json` without reading it. A Cursor Pro or better account is
required by the measured SDK. Sign-in and renewal commands are in the
[Cursor guide](../engineering/CURSOR_SDK_RUNNER.md#credentials-and-billing).

Codex and Claude Code model pickers show what the runner's CLI reports through
live discovery, so a missing new model usually means an outdated CLI. The
Runners pane tells the operator to update that CLI and restart the backend. A
Claude Code runner with no CLI path uses the SDK's bundled CLI, which moves only
with AgentRoom releases. The Models pane footers say the same for the fallback
lists, because adding a model there does not replace a live list.

Only the default runner's unmet required probes block initial setup. A missing
runner not selected as default does not prevent backend launch.

## Threads and diagnostics

The app reads health, config, runners, status, sessions, messages, logs, audit,
and workspace metadata from the backend. It may cancel the active turn through
the fixed endpoint.

Threads uses a full-height session list and detail with independent scrolling.
Local search matches the displayed title, workspace name, or runner id with a
case-insensitive substring after trimming whitespace. Status filters preserve
the newest-updated order. Running includes an active turn even if the status
string differs; Idle and Failed exclude running sessions. All includes unknown
statuses. Summary counts describe all sessions independently of search/filter.

Each thread row and its details show the branch the thread's workspace checkout
is on now, read from the workspace list, because every thread runs on the Mac's
branch. The details also show `gitBranch` as the branch the latest turn started
on. A workspace the app hasn't loaded shows "Branch unknown".

A child thread works in its own worktree workspace, so its row shows that
worktree's branch with a branch symbol and says "Child of <parent title>"
where other rows name the workspace. When the search and status filter leave
both the parent and the child visible, the child's row comes right after its
parent's, indented, newest child first. A child whose parent is filtered out
keeps its own place in the newest-first order, unindented. A closed child stays
in the list as "Closed child of <parent title>" and shows the branch its last
turn ran on, because Close removed its worktree. The Mac only mirrors children:
creating, landing, updating and closing them happen in the visionOS app.

The transcript labels a `system` message by its `origin`, as visionOS does:
`parent_task` is "Task from parent thread", `parent_message` "Message from
parent thread" and `child_report` "Child report". A `system` message with no
origin or an unknown one stays "System".

The Setup pane labels a child's worktree workspace "Worktree". Close is what
unregisters it, so a registered worktree always belongs to an open child.
**Remove** is off for that worktree and for the workspace it was added from,
with a caption saying to close the child first. The backend refuses both
removals anyway (`409 child_workspace` and `409 has_open_children`). A
worktree row shows its branch without the switch menu, because Land needs
the worktree on the child's own branch and the backend refuses a switch there
with `409 child_workspace`.

The store initially selects the first available session. Refresh and sorting
preserve that id. Filtering out the selected session shows a Clear filters
placeholder and hides its controls; removing it shows an unavailable placeholder
until another selection. Failed refresh retains the last successful data and
selection alongside its error. Failed transcript reads remain retryable.

The transcript shows each turn's checklist, the runner's own todo list for
that turn, after the turn's last message. A running turn's checklist with no
message yet goes last. While the turn runs the checklist is expanded with the
item in progress emphasized; once it settles it collapses to one row such as
"4 of 5 done", says how many items were left undone, and says when the backend
cut the list short. The words are the shared ones visionOS uses. While a thread
plan step runs in that turn, the header names the step. The store reads
`GET /api/agent-sessions/:id/checklists` beside the transcript, on the same
poll as messages. Each read tracks its own freshness and updates the transcript
as soon as it finishes. Selecting another thread discards pending results
from the previous selection, including errors. A failed checklist read
keeps the last one shown and retries on the next poll, even for an idle thread.
The read includes a running turn's current checklist. The Events tab labels a
`coding_plan_updated` without an explanation "Checklist updated".

Plan is the third content tab. It shows the selected thread's plan read-only:
objective, completion criteria, status with any pause reason, resume note,
summary, and each step with its outcome and blocker. Plan status, step status,
pause reason and failed-read wording are the shared ones visionOS uses.
`SelectedThreadPlanStore` reads the new selection immediately. Its state is shown only for that session.
It rereads when the latest `agent_plan_changed` for the thread names another
plan or a newer revision, when polling resumes or recovers from a failure,
and when a turn settles. A changed turn count on an idle thread also detects a
whole turn that ran between polls. A `503` retries on the next poll. An absent
plan, an older backend, a `503` and other failures each have their own state. The
reread rules and read outcomes are the shared ones in `AgentRoomClient`.

On macOS 27, Transcript, Events and Plan use the native tabs picker for
content navigation. Earlier supported systems retain the segmented picker.
Each new selection opens Transcript at the latest content. Transcript and Events
keep independent reading positions while switching tabs. A reader follows
appends and growth of the last message until the operator scrolls away. Returning
within 24 points of the bottom or using Jump to latest resumes following.
Unchanged refresh leaves scrolling untouched. Stable row identities preserve a
paused anchor; eviction of an anchor from bounded recent events does not resume
following. Events shows at most the latest 30 session events available in the
status snapshot, in chronological order, rather than a complete event history.
On macOS 15 and later, native scroll geometry and phases distinguish user
movement from content growth and programmatic scrolling. The macOS 14 fallback
retains its AppKit observer. Following pauses while native user input is active.
Polling remains scene-aware and cancellation remains a backend request.

Diagnostics puts process logs and secret-redacted export first, with backend
endpoint snapshots and local app events behind disclosures.

A context-window bar displays runner-supplied occupancy and compaction threshold
only. It never invents a threshold for a runner that did not publish one. The
accessible headroom text carries the same numeric meaning as the visual marker.

Diagnostics export redacts every stored bootstrap value, including slots this
build no longer knows. Status reports only whether a slot is configured.

## Editor language catalog

The bundled backend serves the catalog that ships inside the app. A Mac release
updates it, and visionOS picks up the new catalog the next time it connects.
There is no operator import. An older build created
`$AGENTROOM_HOME/catalog-assets` for one; the backend no longer reads that
folder, and it is safe to delete.

The Advanced pane shows semantic-service readiness below the "Enable editor
language services" toggle. It never shows executable paths, argv, environment
values, absolute project roots, or raw child errors. The
[catalog API](../api/API.md#editor-language-catalog) owns the wire contract;
[language-catalog safety](../safety/TRUST_AND_SAFETY.md#language-catalog) owns
validation and activation.

## Model catalog

The Models pane edits the local copy of the backend's model catalog, whose
loader and precedence live in
[`RUNNERS.md`](../engineering/RUNNERS.md#model-catalog). It reads the bundled
catalog from `dist/runner/modelCatalog.json` beside the backend entrypoint the
app launches. Each runner's list starts from the local copy when that copy
lists the runner, and from the bundled catalog otherwise.

A save writes only the runner sections that differ from the bundled catalog,
so untouched runners keep receiving app updates. A section edited back to the
bundled list is dropped, and a save with no differing section removes the file.
The app writes the file directly and atomically, so editing works while the
backend is stopped. It checks the backend's rules first, trims fields the way
the backend schema does, and refuses to save while any rule fails. The backend
reads the file only at startup. A save made while the backend runs therefore
offers a restart, the same apply rule as managed settings. The Settings window
owns the editor store, so switching sidebar sections preserves model drafts and
the pending-restart notice. Restart observation stays active in every section.
An existing file the app cannot read is reported, and saving replaces it.

## Updates

The build selects `disabled`, `rc`, or `stable`. Source and unsigned builds
default disabled, contain no Sparkle public key or feed, start no updater, and
keep manual update controls disabled with an explanation.

Signed stable builds use the fixed latest-stable feed. Exact
`vX.Y.Z-rc.N` builds use the moving RC appcast whose enclosure points to the
immutable versioned RC asset. `macos-sparkle.mjs` owns this closed mapping.
Packaging rejects a disabled build containing metadata or an enabled build
missing its fixed feed, key, or signing identity.

Overview always shows an App Updates card with the installed version and a
prominent Check for Updates button. The menu bar panel and application menu also
offer Check for Updates, so operators can reach it while the main window is
closed. Disabled builds keep these controls disabled with an explanation.

Sparkle checks enabled channels daily and shows its standard install prompt.
It never installs silently and refuses downgrade. `SUSendProfileInfo` is false.
Automatic checks can be disabled with:

```bash
defaults write dev.agentroom.AgentRoomMac SUEnableAutomaticChecks -bool false
```

Before relaunch, the app records a restart marker only for a running app-owned
backend, holds termination, sends the bounded `SIGINT` then `SIGTERM` sequence,
and cancels termination if the process remains alive. The new app consumes the
marker and restarts that backend. An intentionally stopped backend stays
stopped; app support, Keychain, settings, workspaces, and sessions are retained.

Publication policy and RC validation are in
[Open-source mirror](../operations/OPEN_SOURCE_MIRROR.md).

## Storage and distribution

The app creates:

- `$AGENTROOM_HOME/config`;
- `$AGENTROOM_HOME/state`;
- `$HOME/Developer/AgentRoom/Workspaces`.

It refuses an app-support schema marker from a newer release. The shared
settings file is writable by app and backend; the runner catalog cache is
backend-written and app-read.

Build the distribution from the repository root:

```bash
npx pnpm dist:macos
```

Artifacts appear at:

```text
build/distribution/macos/AgentRoom.app
build/distribution/macos/AgentRoom.dmg
```
