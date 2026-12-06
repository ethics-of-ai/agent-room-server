import "./questionAsk";
import "../plans/planTools";
import "../sketch/agent/sketchToolContract";
import "../children/agent/childToolContract";
import "../suggestions/suggestionTool";
import type { ServiceConfig } from "../domain/models";
import { allRunnerDescriptors } from "../runner/registry";
import { runnerAgentToolCapabilities } from "../runner/shared/agentToolSets";
import { allAgentTools, type AgentToolCapability, type AgentToolDefinition } from "./catalog";

/**
 * Safe public projection of AgentRoom's built-in MCP servers and tools,
 * served by `GET /api/mcp-servers`.
 *
 * Exposes human summaries, read-only posture, live feature gates, and
 * descriptor-derived runner support. Never includes JSON schemas, unavailable
 * texts, standing prompt instructions, executable paths, or secrets, and never
 * branches on runner ids.
 */

export const PUBLIC_MCP_SERVER_CATALOG_SCHEMA_VERSION = 1;

export interface PublicMcpTool {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly readOnly: boolean;
}

export interface PublicMcpToolGroup {
  readonly id: AgentToolCapability;
  readonly title: string;
  readonly summary: string;
  readonly enabled: boolean;
  readonly disabledReason?: string;
  readonly scopeNote?: string;
  readonly runnerKinds: readonly string[];
  readonly tools: readonly PublicMcpTool[];
}

export interface PublicMcpServer {
  readonly id: string;
  readonly name: string;
  /** Open string vocabulary (`"built_in"` in v1; future origins may include runner connectors). */
  readonly origin: string;
  /** Optional open status string reserved for live runner connectors; omitted for built-in servers. */
  readonly status?: string;
  readonly summary: string;
  readonly deliverySummary?: string;
  readonly runnerKinds: readonly string[];
  readonly groups: readonly PublicMcpToolGroup[];
}

export interface PublicMcpServerCatalogResponse {
  readonly schemaVersion: typeof PUBLIC_MCP_SERVER_CATALOG_SCHEMA_VERSION;
  readonly servers: readonly PublicMcpServer[];
}

interface BuiltInGroupMetadata {
  readonly id: AgentToolCapability;
  readonly title: string;
  readonly summary: string;
  readonly isEnabled: (config: ServiceConfig) => boolean;
  readonly disabledReason?: string;
  readonly scopeNote?: string;
}

const BUILT_IN_GROUP_ORDER: readonly BuiltInGroupMetadata[] = [
  {
    id: "plans",
    title: "Thread Plans",
    summary: "Create, revise, run, and finish one durable multi-turn plan per thread.",
    isEnabled: () => true
  },
  {
    id: "sketches",
    title: "Repository Sketches",
    summary: "List, inspect, create, edit, rename, and delete workspace sketch files.",
    isEnabled: () => true
  },
  {
    id: "children",
    title: "Child Threads",
    summary: "Spawn and coordinate parallel child threads in linked Git worktrees.",
    isEnabled: () => true,
    scopeNote: "Parent threads only."
  },
  {
    id: "suggestions",
    title: "Turn Suggestions",
    summary: "Offer one next-step card or composer draft when a turn finishes.",
    isEnabled: (config) => config.turnSuggestionsEnabled !== false,
    disabledReason: "Turned off in Features (Turn suggestions).",
    scopeNote: "Parent threads only."
  },
  {
    id: "questions",
    title: "Clarifying Questions",
    summary: "Ask structured clarifying questions and wait for the person's reply.",
    isEnabled: (config) => config.clarifyingQuestionsEnabled !== false,
    disabledReason: "Turned off in Features (Clarifying questions).",
    scopeNote: "Used by runners without a native question channel."
  }
];

function projectTool(definition: AgentToolDefinition): PublicMcpTool {
  return {
    id: definition.logicalId,
    name: definition.name,
    summary: definition.summary ?? definition.description,
    readOnly: definition.readOnly === true
  };
}

export function publicMcpServerCatalog(config: ServiceConfig): PublicMcpServerCatalogResponse {
  const registeredTools = allAgentTools();
  const descriptors = allRunnerDescriptors();
  const capabilitiesByRunner = new Map<string, ReadonlySet<AgentToolCapability>>(
    descriptors.map((descriptor) => [
      descriptor.id,
      new Set(runnerAgentToolCapabilities(descriptor.id, config))
    ])
  );

  const groups: PublicMcpToolGroup[] = BUILT_IN_GROUP_ORDER.map((meta) => {
    const enabled = meta.isEnabled(config);
    const runnerKinds = descriptors
      .filter((descriptor) => capabilitiesByRunner.get(descriptor.id)?.has(meta.id) === true)
      .map((descriptor) => descriptor.id);
    const tools = registeredTools
      .filter((definition) => definition.requiredCapability === meta.id)
      .map(projectTool);

    return {
      id: meta.id,
      title: meta.title,
      summary: meta.summary,
      enabled,
      ...(!enabled && meta.disabledReason ? { disabledReason: meta.disabledReason } : {}),
      ...(meta.scopeNote ? { scopeNote: meta.scopeNote } : {}),
      runnerKinds,
      tools
    };
  });

  const serverRunnerKinds = descriptors
    .filter((descriptor) =>
      groups.some(
        (group) => group.enabled && group.tools.length > 0 && group.runnerKinds.includes(descriptor.id)
      )
    )
    .map((descriptor) => descriptor.id);

  return {
    schemaVersion: PUBLIC_MCP_SERVER_CATALOG_SCHEMA_VERSION,
    servers: [
      {
        id: "agentroom",
        name: "AgentRoom",
        origin: "built_in",
        summary: "Built-in AgentRoom tools for plans, sketches, child threads, suggestions, and questions.",
        deliverySummary:
          "Served over an in-process MCP server on Claude Code and native tool channels on other supporting runners.",
        runnerKinds: serverRunnerKinds,
        groups
      }
    ]
  };
}
