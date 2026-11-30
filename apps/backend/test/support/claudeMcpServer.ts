import type { ClaudeCodeMcpServerFactory } from "../../src/runner/claudeCode/sdk";

/**
 * The SDK's real MCP server factory, for a `ClaudeCodeRunner` under test. Every
 * child gets the `agentroom` server now, and the adapter's own loader routes
 * through an untransformed dynamic import that vitest cannot run.
 */
export const loadMcpServer = async (): Promise<ClaudeCodeMcpServerFactory> =>
  (await import("@anthropic-ai/claude-agent-sdk")).createSdkMcpServer as unknown as ClaudeCodeMcpServerFactory;
