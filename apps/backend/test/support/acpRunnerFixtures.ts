import type { AgentRunnerEvent, AgentRunnerInputPart } from "../../src/runner/AgentRunner";
import type { AcpAdapterConfig } from "../../src/runner/acp/config";
import type { ServiceConfig } from "../../src/domain/models";
import { writeSyntheticAgent, type SyntheticAgentMode } from "./syntheticAcpAgent";

/** Shared fixtures for the `AcpRunner` test files, which drive the synthetic ACP agent. */

export const serviceConfig = (overrides: Partial<ServiceConfig> = {}): ServiceConfig =>
  ({
    runnerKind: "codex",
    host: "0.0.0.0",
    port: 8787,
    workspaceRoot: "/tmp/workspaces",
    stateDir: "/tmp/state",
    requireAuth: false,
    gitCommandTimeoutMs: 30_000,
    codexArgs: [],
    ...overrides
  }) as ServiceConfig;

export const adapterConfig = (command: string, overrides: Partial<AcpAdapterConfig> = {}): AcpAdapterConfig => ({
  id: "acp_synthetic",
  displayName: "Synthetic Agent",
  command,
  args: [],
  envGrants: [],
  permissionPolicyKey: "acpSyntheticPermissionPolicy",
  ...overrides
});

export async function collect(iterable: AsyncIterable<AgentRunnerEvent>): Promise<AgentRunnerEvent[]> {
  const events: AgentRunnerEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

export function agentFor(mode: SyntheticAgentMode, flags: string[] = []) {
  const agent = writeSyntheticAgent();
  return {
    ...agent,
    adapter: adapterConfig(agent.command, { args: [mode, ...flags] })
  };
}

export const image = (path: string): AgentRunnerInputPart => ({
  type: "localImage",
  path,
  contentType: "image/png"
});

export const assistantText = (events: AgentRunnerEvent[]): string =>
  events
    .filter((event): event is AgentRunnerEvent & { type: "agent_update" } => event.type === "agent_update")
    .map((event) => event.message)
    .join("");

/**
 * Consume a run in the background.
 *
 * A permission turn cannot be collected to completion first: the agent is
 * waiting on the answer this test has to send, so the events have to be
 * readable while the run is still open.
 */
export function stream(iterable: AsyncIterable<AgentRunnerEvent>): {
  events: AgentRunnerEvent[];
  done: Promise<void>;
} {
  const events: AgentRunnerEvent[] = [];
  const done = (async () => {
    for await (const event of iterable) events.push(event);
  })();
  return { events, done };
}

export const canonicalOf = (events: AgentRunnerEvent[], kind: string): Record<string, unknown> | undefined =>
  events
    .filter((event): event is AgentRunnerEvent & { type: "agent_activity" } => event.type === "agent_activity")
    .map((event) => event.activity.canonical as Record<string, unknown> | undefined)
    .find((canonical) => canonical?.kind === kind);

export async function waitForCanonical(
  events: AgentRunnerEvent[],
  kind: string,
  timeoutMs = 10_000
): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  for (;;) {
    const canonical = canonicalOf(events, kind);
    if (canonical) return canonical;
    if (Date.now() - startedAt > timeoutMs) throw new Error(`timed out waiting for ${kind}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export const canonicalKinds = (events: AgentRunnerEvent[]): string[] =>
  events
    .filter((event): event is AgentRunnerEvent & { type: "agent_activity" } => event.type === "agent_activity")
    .map((event) => event.activity.canonical?.kind ?? "none");
