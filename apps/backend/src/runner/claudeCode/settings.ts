import { readFile } from "node:fs/promises";
import type { CodingAgentTurnSettings, ServiceConfig } from "../../domain/models";
// From the import-free defaults leaf, not `domain/schemas`: the registry that
// carries this module's workspace-settings gate is what `domain/schemas` now
// derives its runner-id schema from, so importing schemas here would close a
// require cycle. See `domain/runnerDefaults.ts`.
import { defaultClaudeCodeLoadWorkspaceSkills, defaultClaudeCodePermissionMode } from "../../domain/runnerDefaults";
import type { AgentRunnerInputPart } from "../AgentRunner";
import { commandAudit } from "../shared/commandAudit";
import { CLAUDE_CODE_CHECKLIST_TOOL_USE_NAME } from "./agentTools";
import type { ClaudeCodeCanUseTool } from "./sdk";
import { DIAGRAM_PROMPT_INSTRUCTION } from "../../scene/diagram/prompt";

export type ClaudeCodeEffortLevel = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeCodeEffectiveSettings {
  model?: string;
  effort?: ClaudeCodeEffortLevel;
}

export function effectiveClaudeCodeSettings(
  config: ServiceConfig,
  settings: CodingAgentTurnSettings | undefined
): ClaudeCodeEffectiveSettings {
  const model = settings?.model ?? config.claudeCodeModel;
  const effort = claudeCodeEffort(settings?.reasoningEffort ?? config.claudeCodeReasoningEffort);
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  };
}

/**
 * Map a requested effort onto the five levels the Claude Code CLI accepts.
 *
 * The parameter is a bounded id rather than `CodingAgentReasoningEffort` because
 * a turn's effort is the *advertising runner's* vocabulary under
 * `docs/engineering/RUNNERS.md`, and another registered
 * runner may legitimately offer values this one has never heard of. An
 * unrecognized value is refused here rather than silently running at the CLI's
 * default. The shared turn schema bounds shape rather than vocabulary so an ACP
 * runner can advertise its own ids; that makes this runner boundary responsible
 * for rejecting a value Claude Code did not advertise.
 */
export function claudeCodeEffort(value: string | undefined): ClaudeCodeEffortLevel | undefined {
  if (value === undefined) return undefined;
  if (value === "none" || value === "minimal" || value === "low") return "low";
  if (value === "medium" || value === "high" || value === "xhigh" || value === "max") return value;
  throw new Error(`Claude Code does not offer the reasoning effort "${value}"`);
}

/**
 * AgentRoom's checklist tool, named in the turn checklist reminder. Every
 * turn's child has it in its tool list (`checklistTool.ts`), so the name holds
 * for any configuration.
 */
export function claudeCodeChecklistToolName(): string {
  return CLAUDE_CODE_CHECKLIST_TOOL_USE_NAME;
}

// Billing source must be deterministic: unless the operator explicitly opts
// into inherited provider credentials, scrub every ANTHROPIC_* variable and
// the Claude Code OAuth token so the spawned CLI falls through to the Mac
// user's `claude login` subscription.
//
// AgentRoom's own bearer token is scrubbed unconditionally — it is our
// transport secret, not a provider credential, so the `inherit provider auth`
// opt-in does not cover it and it must not reach the CLI or the tools a
// `bypassPermissions` turn runs. Mirrors terminal/TerminalSessionService.ts and
// `codexChildEnv` in runner/CodexAppServerRunner.ts.
export function claudeCodeChildEnv(config: ServiceConfig): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env.AUTH_TOKEN;
  // `CLAUDE_CODE_ENABLE_TODO_TOOLS` passes through untouched and AgentRoom
  // leaves it unset: the CLI defers the task tools it turns on, and the agent
  // has AgentRoom's own always-loaded checklist tool.
  if (config.claudeCodeInheritProviderAuth) return env;
  for (const name of Object.keys(env)) {
    if (name.startsWith("ANTHROPIC_")) delete env[name];
  }
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return env;
}

// Whether to load the registered workspace's `project` settings source
// (`.claude/settings.json`, `.mcp.json`, `CLAUDE.md`, skills, subagents) for a
// session. Loading it means the workspace's own hooks, MCP servers, `env` /
// `apiKeyHelper`, and `permissions.*` rules take effect inside the spawned CLI,
// so it is only honored when the operator has enabled the toggle AND is running
// the fully-permissive `bypassPermissions` posture — which already trusts the
// registered workspace. Under a stricter configured `permissionMode` the
// workspace's `permissions.allow`/hooks could silently widen the operator's
// chosen posture, so we force isolation (`settingSources: []`) instead of
// documenting the hole. See docs/safety/TRUST_AND_SAFETY.md.
export function loadsWorkspaceSettings(config: ServiceConfig): boolean {
  const permissionMode = config.claudeCodePermissionMode ?? defaultClaudeCodePermissionMode;
  const loadWorkspaceSkills = config.claudeCodeLoadWorkspaceSkills ?? defaultClaudeCodeLoadWorkspaceSkills;
  return loadWorkspaceSkills && permissionMode === "bypassPermissions";
}

export function claudeCodeQueryOptions(
  config: ServiceConfig,
  workspacePath: string,
  settings: ClaudeCodeEffectiveSettings,
  // Capability discovery spawns a probe session in the backend's own cwd (never
  // a registered workspace) and needs only the model list, so it forces
  // isolation: it must never load or execute the backend cwd's project settings
  // (hooks, MCP servers) merely to read `supportedModels()`.
  // `resume` continues a previous SDK session (the SDK reloads its on-disk
  // transcript) after the child process was lost; every other option —
  // including the settings-isolation posture — is rebuilt as for a fresh
  // session, so resuming cannot relax the documented gating.
  // AgentRoom tools: the in-process MCP server, its exact pre-approved names,
  // and their standing instructions for the cached system prompt.
  options: {
    forceIsolation?: boolean;
    resume?: string;
    canUseTool?: ClaudeCodeCanUseTool;
    agentTools?: { mcpServers: Record<string, unknown>; allowedTools: string[]; instructions?: string };
  } = {}
): Record<string, unknown> {
  const permissionMode = config.claudeCodePermissionMode ?? defaultClaudeCodePermissionMode;
  const loadWorkspaceSettings = !options.forceIsolation && loadsWorkspaceSettings(config);
  const diagramInstruction = !options.forceIsolation && config.sceneEngineEnabled !== false
    ? DIAGRAM_PROMPT_INSTRUCTION
    : undefined;
  const append = [diagramInstruction, options.agentTools?.instructions].filter(Boolean).join("\n\n");
  return {
    cwd: workspacePath,
    env: claudeCodeChildEnv(config),
    ...(options.resume ? { resume: options.resume } : {}),
    includePartialMessages: true,
    // A one-line, model-written status for each running subagent, about every
    // 30 s, on `task_progress`. AgentRoom shows it in the background task list.
    agentProgressSummaries: true,
    // When workspace settings load, discover the `project` source and enable
    // every discovered skill; otherwise pass `[]` for full SDK isolation so no
    // on-disk settings/skills/CLAUDE.md/hooks/MCP servers are read.
    settingSources: loadWorkspaceSettings ? ["project"] : [],
    ...(loadWorkspaceSettings ? { skills: "all" } : {}),
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      ...(append ? { append } : {})
    },
    permissionMode,
    ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
    // Passing a callback is what lets the CLI raise `AskUserQuestion` at all
    // (the SDK adds `--permission-prompt-tool stdio`). The runner supplies one
    // only while the clarifying-question channel is enabled and never for the
    // isolated capability probe; see docs/safety/TRUST_AND_SAFETY.md for why
    // every other tool the callback sees is refused exactly as the headless
    // CLI refuses it today.
    ...(options.canUseTool ? { canUseTool: options.canUseTool } : {}),
    // Exact `mcp__agentroom__<name>` entries: they pre-approve AgentRoom's own
    // tools under every permission mode without widening any other tool.
    ...(options.agentTools ? { mcpServers: options.agentTools.mcpServers, allowedTools: options.agentTools.allowedTools } : {}),
    ...(settings.model ? { model: settings.model } : {}),
    ...(settings.effort ? { effort: settings.effort } : {}),
    ...(config.claudeCodeExecutable ? { pathToClaudeCodeExecutable: config.claudeCodeExecutable } : {})
  };
}

export function claudeCodeCommandAudit(config: ServiceConfig): { executableName: string; argsCount: number } {
  return commandAudit(config.claudeCodeExecutable ?? "claude", []);
}

export async function claudeCodeUserMessage(
  prompt: string,
  inputParts: AgentRunnerInputPart[] | undefined,
  sdkSessionId: string | undefined,
  // The CLI echoes it on the turn's result, which is how the result finds its
  // turn when the agent also starts turns of its own.
  uuid?: string
): Promise<Record<string, unknown>> {
  // The Claude Agent SDK has no local-file image source, so each attachment is
  // read off STATE_DIR and inlined as a base64 image block alongside the text.
  const imageBlocks = await Promise.all(
    (inputParts ?? [])
      .filter((part) => part.type === "localImage")
      .map(async (part) => ({
        type: "image",
        source: {
          type: "base64",
          media_type: part.contentType ?? "image/png",
          data: (await readFile(part.path)).toString("base64")
        }
      }))
  );
  return {
    type: "user",
    message: {
      role: "user",
      content: [{ type: "text", text: prompt }, ...imageBlocks]
    },
    parent_tool_use_id: null,
    ...(uuid ? { uuid } : {}),
    ...(sdkSessionId ? { session_id: sdkSessionId } : {})
  };
}
