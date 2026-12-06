import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { allAgentTools } from "../src/agentTools/catalog";
import {
  PUBLIC_MCP_SERVER_CATALOG_SCHEMA_VERSION,
  publicMcpServerCatalog,
  type PublicMcpServerCatalogResponse
} from "../src/agentTools/publicCatalog";
import { getServiceConfig } from "../src/config/serviceConfig";
import type { ServiceConfig } from "../src/domain/models";
import { acpRunnerDescriptor } from "../src/runner/acp/config";
import { registerExternalRunnerDescriptors } from "../src/runner/registry";
import { buildServer } from "../src/server";

const ENV_NAMES = [
  "RUNNER_KIND",
  "CODEX_EXECUTABLE",
  "CODEX_RUNNER_PROTOCOL",
  "CLAUDE_CODE_EXECUTABLE",
  "DEEPSEEK_EXECUTABLE",
  "DEEPSEEK_CORDIS_CONFIG",
  "DSH_CORDIS_CONFIG",
  "CLARIFYING_QUESTIONS_ENABLED",
  "TURN_SUGGESTIONS_ENABLED",
  "AGENTROOM_HOME",
  "WORKSPACE_ROOT",
  "STATE_DIR",
  "AUTH_TOKEN"
];

function testConfig(overrides: Partial<ServiceConfig> = {}): ServiceConfig {
  return {
    runnerKind: "codex",
    host: "127.0.0.1",
    port: 8787,
    workspaceRoot: "/tmp/workspaces",
    stateDir: "/tmp/state",
    requireAuth: false,
    gitCommandTimeoutMs: 30_000,
    codexArgs: [],
    deepseekArgs: [],
    ...overrides
  };
}

async function withEnv(fn: () => Promise<void>): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const name of ENV_NAMES) {
    saved.set(name, process.env[name]);
    delete process.env[name];
  }
  const root = await mkdtemp(join(tmpdir(), "agentroom-mcp-servers-"));
  process.env.AGENTROOM_HOME = join(root, "home");
  process.env.WORKSPACE_ROOT = join(root, "workspaces");
  process.env.STATE_DIR = join(root, "state");
  try {
    await fn();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function withServer(fn: (app: FastifyInstance) => Promise<void>): Promise<void> {
  const { app } = await buildServer({ config: getServiceConfig() });
  try {
    await fn(app);
  } finally {
    await app.close();
  }
}

afterEach(() => {
  registerExternalRunnerDescriptors([]);
});

describe("publicMcpServerCatalog and GET /api/mcp-servers", () => {
  it("gives every built-in registered tool a concise human summary and explicit readOnly flag", () => {
    const definitions = allAgentTools();
    expect(definitions.length).toBe(20);
    for (const definition of definitions) {
      expect(typeof definition.summary, `${definition.logicalId} must declare a human summary`).toBe("string");
      expect(definition.summary?.trim().length, `${definition.logicalId} summary must be non-empty`).toBeGreaterThan(0);
      expect(definition.summary?.length, `${definition.logicalId} summary must be <= 200 chars`).toBeLessThanOrEqual(200);
      expect(typeof definition.readOnly, `${definition.logicalId} must declare explicit boolean readOnly`).toBe("boolean");
    }
  });

  it("serves all 20 built-in tools across the five capability groups and omits update_checklist", async () => {
    await withEnv(async () => {
      await withServer(async (app) => {
        const response = await app.inject({ method: "GET", url: "/api/mcp-servers" });
        expect(response.statusCode).toBe(200);

        const payload = response.json() as PublicMcpServerCatalogResponse;
        expect(payload.schemaVersion).toBe(PUBLIC_MCP_SERVER_CATALOG_SCHEMA_VERSION);
        expect(payload.servers).toHaveLength(1);

        const [server] = payload.servers;
        expect(server.id).toBe("agentroom");
        expect(server.name).toBe("AgentRoom");
        expect(server.origin).toBe("built_in");
        expect(server.status).toBeUndefined();
        expect(server.runnerKinds).toEqual(["codex", "claude_code", "deepseek", "cursor"]);
        expect(server.groups.map((group) => group.id)).toEqual([
          "plans",
          "sketches",
          "children",
          "suggestions",
          "questions"
        ]);

        const allProjectedTools = server.groups.flatMap((group) => group.tools);
        expect(allProjectedTools).toHaveLength(20);
        expect(allProjectedTools.map((tool) => tool.id).sort()).toEqual(
          allAgentTools().map((tool) => tool.logicalId).sort()
        );
        expect(allProjectedTools.some((tool) => tool.name === "update_checklist")).toBe(false);
        expect(response.body).not.toContain("update_checklist");

        const readOnlyIds = allProjectedTools.filter((tool) => tool.readOnly).map((tool) => tool.id).sort();
        expect(readOnlyIds).toEqual([
          "children.list",
          "children.read",
          "plans.get",
          "questions.ask",
          "sketches.inspect",
          "sketches.list"
        ]);

        const questionsGroup = server.groups.find((group) => group.id === "questions");
        expect(questionsGroup?.runnerKinds).toEqual(["deepseek", "cursor"]);
        expect(questionsGroup?.scopeNote).toBe("Used by runners without a native question channel.");
      });
    });
  });

  it("leaks no schemas, unavailable texts, instructions, executable paths, or secrets", async () => {
    await withEnv(async () => {
      process.env.CODEX_EXECUTABLE = "/usr/local/bin/secret-codex-bin";
      process.env.CLAUDE_CODE_EXECUTABLE = "/opt/homebrew/bin/secret-claude-bin";
      process.env.AUTH_TOKEN = "super-secret-bearer-token";
      await withServer(async (app) => {
        const response = await app.inject({ method: "GET", url: "/api/mcp-servers" });
        expect(response.statusCode).toBe(200);
        const body = response.body;
        const payload = response.json() as PublicMcpServerCatalogResponse;

        for (const server of payload.servers) {
          expect(Object.keys(server).sort()).toEqual([
            "deliverySummary",
            "groups",
            "id",
            "name",
            "origin",
            "runnerKinds",
            "summary"
          ]);
          for (const group of server.groups) {
            for (const tool of group.tools) {
              expect(Object.keys(tool).sort()).toEqual(["id", "name", "readOnly", "summary"]);
            }
          }
        }

        expect(body).not.toContain("inputSchema");
        expect(body).not.toContain("outputSchema");
        expect(body).not.toContain("unavailableResult");
        expect(body).not.toContain("expectedRevision");
        expect(body).not.toContain("catalogId");
        expect(body).not.toContain("/usr/local/bin/secret-codex-bin");
        expect(body).not.toContain("/opt/homebrew/bin/secret-claude-bin");
        expect(body).not.toContain("super-secret-bearer-token");
      });
    });
  });

  it("reflects turnSuggestionsEnabled and clarifyingQuestionsEnabled feature gates", () => {
    const catalog = publicMcpServerCatalog(
      testConfig({
        turnSuggestionsEnabled: false,
        clarifyingQuestionsEnabled: false
      })
    );
    const groups = catalog.servers[0].groups;

    const suggestions = groups.find((group) => group.id === "suggestions");
    expect(suggestions?.enabled).toBe(false);
    expect(suggestions?.disabledReason).toBe("Turned off in Features (Turn suggestions).");

    const questions = groups.find((group) => group.id === "questions");
    expect(questions?.enabled).toBe(false);
    expect(questions?.disabledReason).toBe("Turned off in Features (Clarifying questions).");

    const plans = groups.find((group) => group.id === "plans");
    expect(plans?.enabled).toBe(true);
    expect(plans?.disabledReason).toBeUndefined();
  });

  it("omits codex when codexRunnerProtocol is exec and includes it in jsonrpc mode", () => {
    const execCatalog = publicMcpServerCatalog(testConfig({ codexRunnerProtocol: "exec" }));
    expect(execCatalog.servers[0].runnerKinds).toEqual(["claude_code", "deepseek", "cursor"]);
    for (const group of execCatalog.servers[0].groups) {
      expect(group.runnerKinds).not.toContain("codex");
    }

    const jsonRpcCatalog = publicMcpServerCatalog(testConfig({ codexRunnerProtocol: "jsonrpc" }));
    expect(jsonRpcCatalog.servers[0].runnerKinds).toEqual(["codex", "claude_code", "deepseek", "cursor"]);
    expect(jsonRpcCatalog.servers[0].groups.find((group) => group.id === "plans")?.runnerKinds).toContain("codex");
  });

  it("omits admitted external ACP runners whose agentTools mode is none", () => {
    registerExternalRunnerDescriptors([
      acpRunnerDescriptor({
        id: "acp_demo",
        displayName: "ACP Demo",
        command: "/bin/echo",
        args: [],
        envGrants: [],
        permissionPolicyKey: "acpDemoPermissionPolicy"
      })
    ]);

    const catalog = publicMcpServerCatalog(testConfig());
    expect(catalog.servers[0].runnerKinds).not.toContain("acp_demo");
    for (const group of catalog.servers[0].groups) {
      expect(group.runnerKinds).not.toContain("acp_demo");
    }
  });

  it("remains an ungated posture read when AUTH_TOKEN is set", async () => {
    await withEnv(async () => {
      process.env.AUTH_TOKEN = "agentroom-required-token";
      await withServer(async (app) => {
        const response = await app.inject({ method: "GET", url: "/api/mcp-servers" });
        expect(response.statusCode).toBe(200);
        expect((response.json() as PublicMcpServerCatalogResponse).servers[0].id).toBe("agentroom");
      });
    });
  });
});
