import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server";
import type { AgentRoomEvent } from "../src/events/eventTypes";
import type { AgentRunner, AgentRunnerInput } from "../src/runner/AgentRunner";
import { config, registerWorkspaceOffline, waitForSessionWhere } from "./support/agentSessionHarness";

/**
 * The suggestion read and dismiss routes over a real session. The service is
 * driven directly from the runner's turn, as any producer would drive it.
 */

const card = { question: "Run the tests?", options: [{ label: "Run them", message: "Run the full test suite." }] };

type Server = Awaited<ReturnType<typeof buildServer>>;
type Outcome = "run_succeeded" | "run_failed";

/** Runs one queued step per turn, then ends the turn with that step's outcome. */
function scriptedRunner(steps: Array<(input: AgentRunnerInput) => Outcome>): AgentRunner {
  return {
    async getCapabilities() {
      return { runnerKind: "codex", settings: { models: [], defaultSettings: {} } };
    },
    validateInputParts() {},
    async *run(input) {
      const outcome = steps.shift()?.(input) ?? "run_succeeded";
      if (outcome === "run_failed") yield { type: "run_failed", error: "scripted failure" };
      else yield { type: "run_succeeded", message: "done" };
    },
    async cancel() {}
  };
}

async function startServer(steps: Array<(server: Server, input: AgentRunnerInput) => Outcome>, overrides: Parameters<typeof config>[0] = {}) {
  const serviceConfig = await config(overrides);
  const workspace = await registerWorkspaceOffline(serviceConfig);
  const holder: { server?: Server } = {};
  const runner = scriptedRunner(steps.map((step) => (input) => step(holder.server!, input)));
  const server = await buildServer({ config: serviceConfig, runners: { codex: runner } });
  holder.server = server;
  const events: AgentRoomEvent[] = [];
  server.eventBus.subscribe((event) => {
    if (event.type === "agent_suggestion_changed") events.push(event);
  });
  const headers = serviceConfig.requireAuth ? { authorization: `Bearer ${serviceConfig.authToken}` } : {};
  const created = await server.app.inject({ method: "POST", url: "/api/agent-sessions", headers, payload: { workspaceId: workspace.id } });
  const sessionId = created.json().session.id as string;
  const url = `/api/agent-sessions/${sessionId}/suggestion`;
  const read = async () => (await server.app.inject({ method: "GET", url, headers })).json();
  const turn = async () => {
    const response = await server.app.inject({ method: "POST", url: `/api/agent-sessions/${sessionId}/turns`, headers, payload: { message: "go" } });
    expect(response.statusCode).toBe(202);
    await waitForSessionWhere({ inject: (input) => server.app.inject({ ...input, headers }) as any }, sessionId,
      (session) => session?.status !== "running", "the turn to settle");
  };
  return { server, events, headers, sessionId, url, read, turn };
}

const suggest = (payload: unknown, outcome: Outcome = "run_succeeded") => (server: Server, input: AgentRunnerInput): Outcome => {
  expect(server.agentSessions.turnTools.suggestions.setPending(input.sessionId, input.runId, payload)).toEqual({ kind: "recorded" });
  return outcome;
};

describe("turn suggestion routes", () => {
  it("reads null, then the suggestion a succeeded turn left, and clears it on the next turn", async () => {
    const { server, events, sessionId, read, turn } = await startServer([suggest(card), () => "run_succeeded"]);
    expect(await read()).toEqual({ schemaVersion: 1, suggestion: null });

    await turn();
    const body = await read();
    expect(body.schemaVersion).toBe(1);
    expect(body.suggestion).toMatchObject({ sessionId, source: "agent_tool", ...card });
    expect(events.map((event) => event.payload)).toEqual([{ schemaVersion: 1, sessionId, suggestionId: body.suggestion.id }]);
    // Ids only on the broadcast: the text stays behind the read route.
    expect(JSON.stringify(events)).not.toContain("Run the");

    await turn();
    expect(await read()).toEqual({ schemaVersion: 1, suggestion: null });
    expect(events.at(-1)?.payload).toEqual({ schemaVersion: 1, sessionId, suggestionId: null });
    await server.app.close();
  });

  it("shows nothing after a failed turn", async () => {
    const { server, events, read, turn } = await startServer([suggest(card, "run_failed")]);
    await turn();
    expect(await read()).toEqual({ schemaVersion: 1, suggestion: null });
    expect(events).toHaveLength(0);
    await server.app.close();
  });

  it("dismisses the current suggestion and treats a stale id as a success with no change", async () => {
    const { server, events, url, read, turn } = await startServer([suggest(card)]);
    await turn();
    const { suggestion } = await read();

    const stale = await server.app.inject({ method: "POST", url: `${url}/dismiss`, payload: { suggestionId: "not-current" } });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toEqual({ schemaVersion: 1, suggestion: null });
    expect((await read()).suggestion.id).toBe(suggestion.id);

    const dismissed = await server.app.inject({ method: "POST", url: `${url}/dismiss`, payload: { suggestionId: suggestion.id } });
    expect(dismissed.statusCode).toBe(200);
    expect(dismissed.json()).toEqual({ schemaVersion: 1, suggestion: null });
    expect(await read()).toEqual({ schemaVersion: 1, suggestion: null });
    expect(events).toHaveLength(2);

    for (const payload of [{}, { suggestionId: "" }, { suggestionId: suggestion.id, extra: true }]) {
      expect((await server.app.inject({ method: "POST", url: `${url}/dismiss`, payload })).statusCode).toBe(400);
    }
    await server.app.close();
  });

  it("requires the bearer token on both routes and reports an unknown thread", async () => {
    const { server, headers, url } = await startServer([], { requireAuth: true, authToken: "suggestion-token" });
    const dismiss = { method: "POST" as const, url: `${url}/dismiss`, payload: { suggestionId: "any" } };
    expect((await server.app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect((await server.app.inject({ method: "GET", url, headers: { authorization: "Bearer wrong" } })).statusCode).toBe(401);
    expect((await server.app.inject(dismiss)).statusCode).toBe(401);
    expect((await server.app.inject({ method: "GET", url, headers })).statusCode).toBe(200);
    expect((await server.app.inject({ ...dismiss, headers })).statusCode).toBe(200);

    const missing = "/api/agent-sessions/agent-session-missing/suggestion";
    expect((await server.app.inject({ method: "GET", url: missing, headers })).statusCode).toBe(404);
    expect((await server.app.inject({ ...dismiss, url: `${missing}/dismiss`, headers })).statusCode).toBe(404);
    await server.app.close();
  });

  it("returns null and publishes nothing while the setting is off", async () => {
    const { server, events, read, turn } = await startServer([(instance, input) => {
      expect(instance.agentSessions.turnTools.suggestions.setPending(input.sessionId, input.runId, card)).toEqual({ kind: "unavailable" });
      return "run_succeeded";
    }], { turnSuggestionsEnabled: false });
    await turn();
    expect(await read()).toEqual({ schemaVersion: 1, suggestion: null });
    expect(events).toHaveLength(0);
    await server.app.close();
  });
});
