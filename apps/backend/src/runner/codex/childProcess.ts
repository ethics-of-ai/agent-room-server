import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ServiceConfig } from "../../domain/models";
import { redactSecrets } from "../../util/redactSecrets";
import { withTimeout } from "../shared/asyncUtils";
import { JsonRpcLineClient } from "../shared/JsonRpcLineClient";
import { jsonRpcArgs } from "./settings";

const STDERR_TAIL_LIMIT_CHARS = 2_048;
export const CODEX_CLIENT_LABEL = "Codex app-server";

// The app-server writes diagnostics to stderr, and that pipe must always be
// drained: left unconsumed, the OS pipe buffer fills and blocks the child
// mid-write, silently wedging the session. Draining also keeps a bounded tail
// so startup and crash failures can carry the child's own explanation.
export function collectStderrTail(child: ChildProcessWithoutNullStreams): () => string | undefined {
  let tail = "";
  child.stderr.on("data", (chunk: Buffer) => {
    tail = (tail + chunk.toString("utf8")).slice(-STDERR_TAIL_LIMIT_CHARS);
  });
  return () => {
    const text = tail.trim();
    return text.length > 0 ? text : undefined;
  };
}

// The tail is the child's own text, not ours: it can quote a config line or an
// MCP server's diagnostics, so it is redacted before being appended to an error
// that reaches `/api/coding-agent/capabilities`, turn-failure events, and
// `/api/logs`.
export function appendStderrTail(message: string, stderrTail: string | undefined): string {
  return stderrTail ? `${message} (stderr: ${redactSecrets(stderrTail)})` : message;
}

// Codex inherits the operator's environment so it can find its own credentials
// and tooling, minus AgentRoom's bearer token: `AUTH_TOKEN` is our transport
// secret, nothing the app-server or the MCP servers it starts needs, and it
// would otherwise propagate into every process the turn spawns. Mirrors the
// scrubs in terminal/TerminalSessionService.ts and runner/claudeCode/settings.ts.
export function codexChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.AUTH_TOKEN;
  return env;
}

export interface CodexProbeOptions {
  readonly initializeTimeoutMs: number;
  readonly initializeTimeoutMessage: string;
}

/**
 * Spawns one isolated Codex app-server child in the backend's cwd (never a
 * registered workspace), initializes JSON-RPC, runs `run`, and tears down the
 * client and child process unconditionally.
 */
export async function withCodexProbeClient<T>(
  config: ServiceConfig,
  options: CodexProbeOptions,
  run: (client: JsonRpcLineClient) => Promise<T>,
  onError: (error: unknown, stderrTail: string | undefined) => T
): Promise<T> {
  if (!config.codexExecutable) {
    return onError(new Error("Codex runner requires CODEX_EXECUTABLE"), undefined);
  }

  const child = spawn(config.codexExecutable, jsonRpcArgs(config.codexArgs), {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
    env: codexChildEnv()
  });
  const stderrTail = collectStderrTail(child);
  const client = new JsonRpcLineClient(child, CODEX_CLIENT_LABEL);

  try {
    await withTimeout(
      client.request("initialize", {
        clientInfo: {
          name: "agentroom",
          title: "AgentRoom",
          version: "0.1.0"
        },
        capabilities: {
          experimentalApi: true
        }
      }),
      options.initializeTimeoutMs,
      options.initializeTimeoutMessage
    );
    return await run(client);
  } catch (error) {
    return onError(error, stderrTail());
  } finally {
    client.dispose();
    if (!child.killed && child.exitCode === null) {
      child.kill("SIGTERM");
    }
  }
}
