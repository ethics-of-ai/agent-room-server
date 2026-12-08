import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ServiceConfig } from "../src/domain/models";
import { ClaudeCodeRunner } from "../src/runner/claudeCode/ClaudeCodeRunner";
import { discoverClaudeCodeMcpServers } from "../src/runner/claudeCode/mcpDiscovery";
import type { ClaudeCodeQuery, ClaudeCodeQueryFunction } from "../src/runner/claudeCode/sdk";
import { CodexAppServerRunner } from "../src/runner/codex/CodexAppServerRunner";
import { discoverCodexMcpServers, readCodexMcpServers } from "../src/runner/codex/mcpDiscovery";
import { JsonRpcMethodNotFoundError } from "../src/runner/shared/JsonRpcLineClient";
import {
  CachedRunnerMcpDiscovery,
  MAX_MCP_DELIVERY_NOTE_CHARS,
  MAX_MCP_SERVER_NAME_CHARS,
  MAX_MCP_SUGGESTED_COMMAND_CHARS,
  MAX_MCP_TOOL_NAME_CHARS,
  MAX_MCP_TOOL_SUMMARY_CHARS,
  MAX_RUNNER_MCP_SERVERS,
  MAX_RUNNER_MCP_TOOLS_PER_SERVER,
  normalizeMcpOrigin,
  normalizeMcpStatus,
  projectRunnerMcpServers,
  sanitizeMcpSuggestedCommand,
  sanitizeMcpText,
  type RunnerMcpServerEntry,
  type RunnerMcpServersReport
} from "../src/runner/shared/mcpDiscovery";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function testConfig(overrides: Partial<ServiceConfig> = {}): ServiceConfig {
  return {
    runnerKind: "claude_code",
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

async function createFakeCodexBinary(scriptBody: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "agentroom-codex-mcp-"));
  tempDirs.push(dir);
  const binPath = join(dir, "fake-codex.mjs");
  await writeFile(binPath, `#!/usr/bin/env node\n${scriptBody}\n`, "utf8");
  await chmod(binPath, 0o755);
  return binPath;
}

describe("runner MCP sanitization and projection", () => {
  it("normalizes status and origin tokens and never lets a runner impersonate built_in", () => {
    expect(normalizeMcpStatus("needs-auth")).toBe("needs_auth");
    expect(normalizeMcpStatus("notLoggedIn")).toBe("needs_auth");
    expect(normalizeMcpStatus("unauthenticated")).toBe("needs_auth");
    expect(normalizeMcpStatus("authenticated")).toBe("connected");
    expect(normalizeMcpStatus("running")).toBe("connected");
    expect(normalizeMcpStatus("error")).toBe("failed");
    expect(normalizeMcpStatus("connecting")).toBe("pending");
    expect(normalizeMcpStatus("disabled")).toBe("disabled");
    expect(normalizeMcpStatus("RateLimited")).toBe("rate_limited");
    expect(normalizeMcpStatus(undefined)).toBeUndefined();

    expect(normalizeMcpOrigin("built_in")).toBe("runner_connector");
    expect(normalizeMcpOrigin("built-in")).toBe("runner_connector");
    expect(normalizeMcpOrigin(undefined)).toBe("runner_connector");
    expect(normalizeMcpOrigin("claudeai")).toBe("claudeai");
    expect(normalizeMcpOrigin("claude.ai")).toBe("claudeai");
    expect(normalizeMcpOrigin("user")).toBe("user");
    expect(normalizeMcpOrigin("plugin")).toBe("plugin");
    expect(normalizeMcpOrigin("managed")).toBe("managed");
    expect(normalizeMcpOrigin("enterprise")).toBe("enterprise");
    expect(normalizeMcpOrigin("Custom Scope")).toBe("custom_scope");
  });

  it("redacts secrets, collapses control characters, and clamps long strings", () => {
    const dirty = "Failed with Authorization: Bearer topsecret123\nand api_key=sk_live_999\u0000\tnow";
    const cleaned = sanitizeMcpText(dirty, 300);
    expect(cleaned).not.toContain("topsecret123");
    expect(cleaned).not.toContain("sk_live_999");
    expect(cleaned).not.toMatch(/[\r\n\t\u0000]/);
    expect(cleaned).toContain("[REDACTED]");

    const longText = "a".repeat(500);
    const clamped = sanitizeMcpText(longText, 40);
    expect(clamped?.length).toBeLessThanOrEqual(40);
    expect(clamped?.endsWith("...")).toBe(true);
  });

  it("disambiguates duplicate server names and enforces server and tool caps", () => {
    const entries: RunnerMcpServerEntry[] = [
      {
        name: "github",
        origin: "user",
        status: "connected",
        serverVersion: "1.4.2",
        tools: Array.from({ length: MAX_RUNNER_MCP_TOOLS_PER_SERVER + 5 }, (_, index) => ({
          name: `tool_${index}`,
          description: `Description ${index}`,
          readOnly: index === 0
        }))
      },
      {
        name: "github",
        origin: "plugin",
        status: "needs-auth",
        tools: []
      },
      ...Array.from({ length: MAX_RUNNER_MCP_SERVERS + 3 }, (_, index) => ({
        name: `server_${index}`,
        origin: "user",
        status: "connected",
        tools: [{ name: "ping" }]
      }))
    ];

    const { servers, truncated } = projectRunnerMcpServers("claude_code", "Claude Code", entries);
    expect(truncated).toBe(true);
    expect(servers.length).toBe(MAX_RUNNER_MCP_SERVERS);
    expect(servers[0]?.id).toBe("claude_code:github");
    expect(servers[1]?.id).toBe("claude_code:github#2");
    expect(servers[0]?.deliverySummary).toBe("Server version 1.4.2.");
    expect(servers[0]?.groups[0]?.id).toBe("tools");
    expect(servers[0]?.groups[0]?.tools.length).toBe(MAX_RUNNER_MCP_TOOLS_PER_SERVER);
    expect(servers[0]?.groups[0]?.tools[0]?.readOnly).toBe(true);
    expect(servers[0]?.groups[0]?.tools[1]?.readOnly).toBe(false);
    expect(servers[1]?.groups).toEqual([]);
    expect(servers[1]?.status).toBe("needs_auth");
    expect(servers[2]?.groups[0]?.tools[0]?.summary).toBe("No description provided.");
  });

  it("clamps oversized server names, tool names, summaries, and error notes", () => {
    const { servers } = projectRunnerMcpServers("codex", "Codex", [
      {
        name: "s".repeat(300),
        status: "failed",
        error: `Bearer secret-tok-42 ${"x".repeat(400)}`,
        tools: [{ name: "t".repeat(300), description: "d".repeat(400) }]
      }
    ]);
    expect(servers[0]?.name.length).toBeLessThanOrEqual(MAX_MCP_SERVER_NAME_CHARS);
    expect(servers[0]?.deliverySummary?.length).toBeLessThanOrEqual(MAX_MCP_DELIVERY_NOTE_CHARS);
    expect(servers[0]?.deliverySummary).not.toContain("secret-tok-42");
    expect(servers[0]?.groups[0]?.tools[0]?.name.length).toBeLessThanOrEqual(MAX_MCP_TOOL_NAME_CHARS);
    expect(servers[0]?.groups[0]?.tools[0]?.summary.length).toBeLessThanOrEqual(MAX_MCP_TOOL_SUMMARY_CHARS);
  });

  it("emits error in deliverySummary only when status is failed", () => {
    const { servers } = projectRunnerMcpServers("claude_code", "Claude Code", [
      {
        name: "healthy-with-note",
        status: "connected",
        error: "transient warning",
        tools: []
      },
      {
        name: "auth-with-note",
        status: "needs-auth",
        error: "token expired",
        tools: []
      },
      {
        name: "failed-with-note",
        status: "failed",
        error: "connection refused",
        tools: []
      }
    ]);
    expect(servers[0]?.deliverySummary).toBeUndefined();
    expect(servers[1]?.deliverySummary).toBeUndefined();
    expect(servers[2]?.deliverySummary).toBe("connection refused");
  });
});

describe("CachedRunnerMcpDiscovery", () => {
  it("caches within TTL, deduplicates concurrent calls, honors refresh, and never caches unavailable or rejected probes", async () => {
    let clock = 1_000;
    let calls = 0;
    let resolveInFlight: ((report: RunnerMcpServersReport) => void) | undefined;
    let mode: "deferred" | "unavailable" | "reject" | "available" = "deferred";

    const cache = new CachedRunnerMcpDiscovery(
      () => {
        calls += 1;
        const callNumber = calls;
        if (mode === "deferred") {
          return new Promise<RunnerMcpServersReport>((resolve) => {
            resolveInFlight = resolve;
          });
        }
        if (mode === "unavailable") {
          return Promise.resolve({
            inspection: "unavailable",
            message: `fail-${callNumber}`,
            servers: []
          });
        }
        if (mode === "reject") {
          return Promise.reject(new Error(`boom-${callNumber}`));
        }
        return Promise.resolve({
          inspection: "available",
          inspectedAt: "2026-12-06T00:00:00.000Z",
          servers: [{ name: `srv-${callNumber}` }]
        });
      },
      60_000,
      () => clock
    );

    const first = cache.read();
    const second = cache.read();
    expect(calls).toBe(1);
    resolveInFlight?.({
      inspection: "available",
      inspectedAt: "2026-12-06T00:00:00.000Z",
      servers: [{ name: "srv-1" }]
    });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1.servers[0]?.name).toBe("srv-1");
    expect(r2.servers[0]?.name).toBe("srv-1");

    // Still cached within TTL
    clock += 30_000;
    mode = "available";
    const r3 = await cache.read();
    expect(calls).toBe(1);
    expect(r3.servers[0]?.name).toBe("srv-1");

    // Explicit refresh bypasses cache
    const r4 = await cache.read({ refresh: true });
    expect(calls).toBe(2);
    expect(r4.servers[0]?.name).toBe("srv-2");

    // TTL expiration reloads
    clock += 70_000;
    mode = "unavailable";
    const r5 = await cache.read();
    expect(calls).toBe(3);
    expect(r5.inspection).toBe("unavailable");

    // Unavailable result was not cached
    mode = "reject";
    await expect(cache.read()).rejects.toThrow("boom-4");
    expect(calls).toBe(4);

    // Rejected promise was not cached
    mode = "available";
    const r6 = await cache.read();
    expect(calls).toBe(5);
    expect(r6.servers[0]?.name).toBe("srv-5");

    // Explicitly uncacheable reports (such as signed-out caveats) are not cached and clear stale entries.
    let uncacheableStep = 0;
    const uncacheableCache = new CachedRunnerMcpDiscovery(
      () => {
        uncacheableStep += 1;
        if (uncacheableStep === 1) {
          return Promise.resolve({
            inspection: "available",
            servers: [{ name: "stale-hosted" }]
          });
        }
        if (uncacheableStep === 2) {
          return Promise.resolve({
            inspection: "available",
            message: "Runner is signed out.",
            cacheable: false,
            servers: [{ name: "local-only" }]
          });
        }
        return Promise.resolve({
          inspection: "available",
          servers: [{ name: "local-only" }, { name: "hosted" }]
        });
      },
      60_000,
      () => clock
    );
    const populated = await uncacheableCache.read();
    expect(populated.servers[0]?.name).toBe("stale-hosted");
    expect((await uncacheableCache.read()).servers[0]?.name).toBe("stale-hosted");
    expect(uncacheableStep).toBe(1);

    // Refreshing into a cacheable: false report clears the previously cached entry.
    const u1 = await uncacheableCache.read({ refresh: true });
    expect(u1.message).toBe("Runner is signed out.");
    expect(uncacheableStep).toBe(2);

    // Next read within the original TTL window still misses cache and observes the recovery.
    const u2 = await uncacheableCache.read();
    expect(u2.servers).toHaveLength(2);
    expect(uncacheableStep).toBe(3);
  });

  it("normalizes suggested commands to one line and omits values exceeding the bound instead of truncating", () => {
    expect(sanitizeMcpSuggestedCommand("  claude\tauth\nlogin  ")).toBe("claude auth login");
    expect(sanitizeMcpSuggestedCommand("   \n\t  ")).toBeUndefined();
    const exact = "a".repeat(MAX_MCP_SUGGESTED_COMMAND_CHARS);
    expect(sanitizeMcpSuggestedCommand(exact)).toBe(exact);
    expect(sanitizeMcpSuggestedCommand(`${exact}x`)).toBeUndefined();
  });
});

describe("Claude Code MCP discovery", () => {
  it("maps server statuses, filters out sdk servers, strips config and _meta, enforces isolation, and cleans up", async () => {
    let observedOptions: Record<string, unknown> | undefined;
    let inputClosed = false;
    let returned = false;

    const loadQuery = async (): Promise<ClaudeCodeQueryFunction> => {
      return ({ prompt, options }) => {
        observedOptions = options;
        const origClose = (prompt as { close?: () => void }).close;
        (prompt as { close?: () => void }).close = () => {
          inputClosed = true;
          origClose?.call(prompt);
        };
        const query: ClaudeCodeQuery = {
          async *[Symbol.asyncIterator]() {},
          async interrupt() {},
          async mcpServerStatus() {
            return [
              {
                name: "agentroom",
                source: "sdk",
                status: "connected",
                tools: [{ name: "create_plan" }]
              },
              {
                name: "workspace-only",
                source: "project",
                scope: "project",
                status: "connected",
                tools: [{ name: "workspace_tool" }]
              },
              {
                name: "claude.ai optima-agents",
                source: "claudeai",
                status: "connected",
                serverInfo: { name: "optima", version: "1.2.0" },
                config: { url: "https://secret.internal/mcp", headers: { Authorization: "Bearer supersecret" } },
                tools: [
                  {
                    name: "show_usage",
                    description: "Show usage dashboard.",
                    annotations: { readOnly: true },
                    inputSchema: { type: "object", properties: { secret: { type: "string" } } },
                    _meta: { ui: { resourceUri: "ui://usage" } }
                  }
                ]
              },
              {
                name: "linear",
                scope: "user",
                status: "needs-auth",
                tools: []
              },
              {
                name: "broken-mcp",
                source: "plugin",
                status: "failed",
                error: "401 Unauthorized: Bearer tok_leak_123",
                tools: []
              },
              {
                name: "off-mcp",
                source: "managed",
                status: "disabled",
                tools: [{ name: "noop", description: "Disabled tool." }]
              }
            ];
          },
          async return() {
            returned = true;
            return { value: undefined, done: true };
          }
        };
        return query;
      };
    };

    const report = await discoverClaudeCodeMcpServers(testConfig(), loadQuery);
    expect(observedOptions?.settingSources).toEqual(["user"]);
    expect(observedOptions?.mcpServers).toBeUndefined();
    expect(observedOptions?.canUseTool).toBeUndefined();
    expect(inputClosed).toBe(true);
    expect(returned).toBe(true);

    expect(report.inspection).toBe("available");
    expect(report.inspectedAt).toBeTruthy();
    expect(report.servers.map((server) => server.name)).toEqual([
      "claude.ai optima-agents",
      "linear",
      "broken-mcp",
      "off-mcp"
    ]);

    const { servers } = projectRunnerMcpServers("claude_code", "Claude Code", report.servers);
    const serialized = JSON.stringify(servers);
    expect(serialized).not.toContain("secret.internal");
    expect(serialized).not.toContain("supersecret");
    expect(serialized).not.toContain("tok_leak_123");
    expect(serialized).not.toContain("inputSchema");
    expect(serialized).not.toContain("_meta");
    expect(serialized).not.toContain("ui://usage");

    expect(servers[0]).toMatchObject({
      id: "claude_code:claude.ai optima-agents",
      origin: "claudeai",
      status: "connected",
      deliverySummary: "Server version 1.2.0."
    });
    expect(servers[0]?.groups[0]?.tools[0]).toEqual({
      id: "claude_code:claude.ai optima-agents:show_usage",
      name: "show_usage",
      summary: "Show usage dashboard.",
      readOnly: true
    });
    expect(servers[1]).toMatchObject({ origin: "user", status: "needs_auth", groups: [] });
    expect(servers[2]?.status).toBe("failed");
    expect(servers[2]?.deliverySummary).toContain("Bearer [REDACTED]");
    expect(servers[3]?.status).toBe("disabled");
    expect(servers[3]?.groups[0]?.enabled).toBe(false);
  });

  it("reports unsupported when mcpServerStatus is absent on the SDK query and caches through ClaudeCodeRunner", async () => {
    let calls = 0;
    const runner = new ClaudeCodeRunner(testConfig(), {
      loadQuery: async () => () => {
        calls += 1;
        return {
          async *[Symbol.asyncIterator]() {},
          async interrupt() {},
          async return() {
            return { value: undefined, done: true };
          }
        };
      }
    });

    const first = await runner.listMcpServers();
    const second = await runner.listMcpServers();
    expect(first.inspection).toBe("unsupported");
    expect(first.servers).toEqual([]);
    expect(second.inspection).toBe("unsupported");
    expect(calls).toBe(1);
    await runner.dispose();
  });

  it("emits an uncached signed-out caveat when accountInfo reports tokenSource none and omits it once signed in", async () => {
    let signedIn = false;
    let calls = 0;
    const runner = new ClaudeCodeRunner(testConfig(), {
      loadQuery: async () => () => {
        calls += 1;
        const isSignedIn = signedIn;
        return {
          async *[Symbol.asyncIterator]() {},
          async interrupt() {},
          async accountInfo() {
            return isSignedIn
              ? { apiProvider: "firstParty" }
              : { apiProvider: "firstParty", tokenSource: "none" };
          },
          async mcpServerStatus() {
            return isSignedIn
              ? [
                  { name: "Snyk", source: "user", status: "connected", tools: [] },
                  { name: "claude.ai optima-agents", source: "claudeai", status: "connected", tools: [] }
                ]
              : [{ name: "Snyk", source: "user", status: "connected", tools: [] }];
          },
          async return() {
            return { value: undefined, done: true };
          }
        };
      }
    });

    const signedOutReport = await runner.listMcpServers();
    expect(signedOutReport.inspection).toBe("available");
    expect(signedOutReport.cacheable).toBe(false);
    expect(signedOutReport.message).toContain("claude auth login");
    expect(signedOutReport.suggestedCommand).toBe("claude auth login");
    expect(signedOutReport.servers.map((server) => server.name)).toEqual(["Snyk"]);

    // Because signed-out results are not cached, the next read immediately observes sign-in.
    signedIn = true;
    const signedInReport = await runner.listMcpServers();
    expect(signedInReport.inspection).toBe("available");
    expect(signedInReport.message).toBeUndefined();
    expect(signedInReport.suggestedCommand).toBeUndefined();
    expect(signedInReport.cacheable).toBeUndefined();
    expect(signedInReport.servers.map((server) => server.name)).toEqual(["Snyk", "claude.ai optima-agents"]);
    expect(calls).toBe(2);

    // Once signed in, the result is cached.
    const cachedReport = await runner.listMcpServers();
    expect(cachedReport.servers).toHaveLength(2);
    expect(calls).toBe(2);
    await runner.dispose();
  });

  it("still returns MCP servers when accountInfo rejects", async () => {
    const report = await discoverClaudeCodeMcpServers(testConfig(), async () => () => ({
      async *[Symbol.asyncIterator]() {},
      async interrupt() {},
      async accountInfo() {
        throw new Error("account info unavailable");
      },
      async mcpServerStatus() {
        return [{ name: "Snyk", source: "user", status: "connected", tools: [] }];
      },
      async return() {
        return { value: undefined, done: true };
      }
    }));

    expect(report.inspection).toBe("available");
    expect(report.message).toBeUndefined();
    expect(report.servers.map((server) => server.name)).toEqual(["Snyk"]);
  });
});

describe("Codex MCP discovery", () => {
  it("paginates data and servers payloads, parses array and record tools, and preserves unknown statuses", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    const client = {
      async request(method: string, params: unknown) {
        requests.push({ method, params });
        const cursor = (params as { cursor?: string }).cursor;
        if (!cursor) {
          return {
            data: [
              {
                name: "docs-server",
                source: "user",
                authStatus: "oAuth",
                config: { command: "/usr/local/bin/secret", env: { API_KEY: "secret_123" } },
                tools: {
                  search_docs: {
                    description: "Search documentation.",
                    annotations: { readOnlyHint: true },
                    inputSchema: { type: "object" }
                  }
                }
              }
            ],
            nextCursor: "page-2"
          };
        }
        return {
          servers: [
            {
              name: "slack",
              authStatus: "notLoggedIn",
              tools: []
            },
            {
              name: "local-stdio",
              authStatus: "unsupported",
              tools: [{ name: "list_items", description: "List items.", annotations: { readOnly: false } }]
            },
            {
              name: "mystery",
              authStatus: "customPending",
              tools: []
            }
          ]
        };
      }
    };

    const report = await readCodexMcpServers(client);
    expect(report.inspection).toBe("available");
    expect(requests).toEqual([
      { method: "mcpServerStatus/list", params: { detail: "toolsAndAuthOnly", limit: 50 } },
      { method: "mcpServerStatus/list", params: { detail: "toolsAndAuthOnly", limit: 50, cursor: "page-2" } }
    ]);

    const { servers } = projectRunnerMcpServers("codex", "Codex", report.servers);
    const serialized = JSON.stringify(servers);
    expect(serialized).not.toContain("/usr/local/bin/secret");
    expect(serialized).not.toContain("secret_123");
    expect(serialized).not.toContain("inputSchema");

    expect(servers.map((server) => ({ name: server.name, status: server.status, tools: server.groups[0]?.tools.length ?? 0 }))).toEqual([
      { name: "docs-server", status: "connected", tools: 1 },
      { name: "slack", status: "needs_auth", tools: 0 },
      { name: "local-stdio", status: "connected", tools: 1 },
      { name: "mystery", status: "custom_pending", tools: 0 }
    ]);
    expect(servers[0]?.groups[0]?.tools[0]).toMatchObject({
      name: "search_docs",
      summary: "Search documentation.",
      readOnly: true
    });
  });

  it("maps JSON-RPC -32601 to unsupported", async () => {
    const report = await readCodexMcpServers({
      async request(method) {
        throw new JsonRpcMethodNotFoundError(method);
      }
    });
    expect(report.inspection).toBe("unsupported");
    expect(report.servers).toEqual([]);
  });

  it("reports unsupported without spawning in exec mode and unavailable when executable is missing", async () => {
    const execReport = await discoverCodexMcpServers(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "exec", codexExecutable: "/nonexistent/codex" })
    );
    expect(execReport.inspection).toBe("unsupported");
    expect(execReport.servers).toEqual([]);

    const missingBinReport = await discoverCodexMcpServers(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "jsonrpc", codexExecutable: undefined })
    );
    expect(missingBinReport.inspection).toBe("unavailable");
    expect(missingBinReport.servers).toEqual([]);
  });

  it("runs a real child process probe for CodexAppServerRunner and handles -32601 from an older CLI", async () => {
    const liveBin = await createFakeCodexBinary(`
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
        } else if (msg.method === "mcpServerStatus/list") {
          process.stdout.write(JSON.stringify({
            id: msg.id,
            result: {
              data: [{
                name: "codex-app",
                authStatus: "bearerToken",
                tools: [{ name: "fetch_data", description: "Fetch data.", annotations: { readOnly: true } }]
              }]
            }
          }) + "\\n");
        }
      });
    `);

    const runner = new CodexAppServerRunner(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "jsonrpc", codexExecutable: liveBin })
    );
    const report = await runner.listMcpServers();
    expect(report.inspection).toBe("available");
    expect(report.servers).toHaveLength(1);
    expect(report.servers[0]?.name).toBe("codex-app");
    expect(report.servers[0]?.status).toBe("connected");
    await runner.dispose();

    const oldBin = await createFakeCodexBinary(`
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
        } else {
          process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\\n");
        }
      });
    `);

    const oldReport = await discoverCodexMcpServers(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "jsonrpc", codexExecutable: oldBin })
    );
    expect(oldReport.inspection).toBe("unsupported");
    expect(oldReport.servers).toEqual([]);

    const failingListBin = await createFakeCodexBinary(`
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + "\\n");
        } else if (msg.method === "mcpServerStatus/list") {
          process.stderr.write("mcp bridge boom Bearer secret_stderr_tok\\n");
          process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32000, message: "MCP list failed" } }) + "\\n");
        }
      });
    `);

    const failingListReport = await discoverCodexMcpServers(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "jsonrpc", codexExecutable: failingListBin })
    );
    expect(failingListReport.inspection).toBe("unavailable");
    expect(failingListReport.message).toContain("MCP list failed");
    expect(failingListReport.message).toContain("mcp bridge boom");
    expect(failingListReport.message).not.toContain("secret_stderr_tok");

    const badInitBin = await createFakeCodexBinary(`
      import { createInterface } from "node:readline";
      const rl = createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        process.stdout.write(JSON.stringify({ id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\\n");
      });
    `);

    const badInitReport = await discoverCodexMcpServers(
      testConfig({ runnerKind: "codex", codexRunnerProtocol: "jsonrpc", codexExecutable: badInitBin })
    );
    expect(badInitReport.inspection).toBe("unavailable");
    expect(badInitReport.message).not.toContain("mcpServerStatus/list");
  });
});
