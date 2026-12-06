# Documentation

Use the smallest reference that owns the work.

## Backend and contracts

- [Architecture](architecture/ARCHITECTURE.md) maps responsibilities and source
  entry points.
- [API](api/API.md) defines REST and WebSocket behavior.
- [Trust and safety](safety/TRUST_AND_SAFETY.md) owns gates, bounds, trust
  decisions, and known limitations.
- [Local Mac server](operations/LOCAL_MAC_SERVER.md) covers setup, recovery, and
  smoke checks.

For a focused change, start with the matching sections:

| Task | API contract | Trust contract |
| --- | --- | --- |
| Managed settings | [Config](api/API.md#config) | [Settings and migration](safety/TRUST_AND_SAFETY.md#managed-settings) |
| Runner discovery | [Capabilities](api/API.md#coding-agent-capabilities) | [Catalog and readiness](safety/TRUST_AND_SAFETY.md#runner-catalog-and-readiness) |
| Built-in & runner MCP servers | [MCP Servers](api/API.md#built-in-mcp-servers) | [MCP catalog & runner inspection](safety/TRUST_AND_SAFETY.md#built-in-mcp-server-catalog) |
| Sessions and turns | [Agent sessions](api/API.md#agent-sessions) | [Persistence](safety/TRUST_AND_SAFETY.md#session-persistence) |
| Files and search | [Workspaces](api/API.md#workspaces) | [Workspace files](safety/TRUST_AND_SAFETY.md#workspace-files) |
| Media previews | [Media reads](api/API.md#tree-file-preview-and-media) | [Media bounds](safety/TRUST_AND_SAFETY.md#file-index-search-preview-media-and-skills) |
| Git mutations | [Git operations](api/API.md#mutating-git-operations) | [Git safety](safety/TRUST_AND_SAFETY.md#git-operations) |
| Git history and commit diffs | [History reads](api/API.md#git-history-and-historical-diffs) | [Git safety](safety/TRUST_AND_SAFETY.md#git-operations) |
| Permission input | [Permission answers](api/API.md#permission-answers) | [Approval](safety/TRUST_AND_SAFETY.md#permission-approval) |
| Question input | [Question answers](api/API.md#clarifying-question-answers) | [Questions and storage](safety/TRUST_AND_SAFETY.md#clarifying-questions) |
| Thread plans | [Plan read and event](api/API.md#thread-plans) | [Plan bounds and storage](safety/TRUST_AND_SAFETY.md#thread-plans) |
| Turn suggestions | [Suggestion read, dismiss and event](api/API.md#turn-suggestions) | [What a suggestion can do](safety/TRUST_AND_SAFETY.md#turn-suggestions) |
| Language services | [Semantic protocol](api/API.md#editor-language-services) | [Execution](safety/TRUST_AND_SAFETY.md#language-services) |

## Runners

- [Runner architecture](engineering/RUNNERS.md) defines registry ownership,
  canonical events, lifecycle, settings, permissions, questions, and
  AgentRoom tools, including thread plans.
- [DeepSeek Harness](engineering/DEEPSEEK_HARNESS_RUNNER.md) covers its runtime
  and composition.
- [Cursor SDK](engineering/CURSOR_SDK_RUNNER.md) covers SDK integration,
  credentials, packaging, and open checks.
- [ACP conformance](engineering/ACP_CONFORMANCE.md) is the attended verification
  procedure for a real external agent.

## Apple client and operations

- [macOS client](clients/MACOS.md) covers backend supervision, settings,
  bootstrap, diagnostics, and updates.
- [SwiftUI standards](engineering/SWIFTUI_STANDARDS.md) defines shared Apple
  source structure and quality rules.
- [Open-source mirror](operations/OPEN_SOURCE_MIRROR.md) defines publication,
  release, and private/public boundaries.

## Implementation plans

- [macOS app design](plans/MACOS_APP_DESIGN_PLAN.md) records the implementation
  batches and remaining visual acceptance checks. Shipped behavior lives in
  [macOS](clients/MACOS.md).

- [Agent plan tools](plans/AGENT_PLAN_TOOLS_PLAN.md) records the worker sequence
  and implementation contract for one durable plan per thread across the four
  built-in runners, with the handoff record of each stage and its open live
  checks. The implemented behavior lives in the references above.

The visionOS client and its Apple evidence stay in the private repository.
Some shared references may describe those contracts without publishing the
private app source.
The [harness profile](api/API.md#harness) also advertises private Apple uplift
plan and skill paths, labeled as private-source references. Public users can
use the shared SwiftUI standards and current official Apple documentation;
the profile does not fetch those documents or invoke skills automatically.
