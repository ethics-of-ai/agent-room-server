import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildServer } from "../src/server";
import type { AgentSessionTurn } from "../src/domain/models";
import { boundedTurnChecklist } from "../src/domain/turnChecklist";
import { codingEventFromRunnerActivity } from "../src/protocol/coding/events";
import type { AgentRunner, AgentRunnerEvent, CanonicalPlanStep } from "../src/runner/AgentRunner";
import { TURN_CHECKLIST_READ_LIMIT, turnChecklistsForSession } from "../src/agent/turnChecklists";
import { config, registerWorkspaceOffline, waitForSession } from "./support/agentSessionHarness";

const SECRET_ITEM = "Rotate the staging key";

function checklistEvent(steps: CanonicalPlanStep[], explanation?: string): AgentRunnerEvent {
  return {
    type: "agent_activity",
    activity: {
      kind: "claude_code_checklist_updated",
      title: "Checklist updated",
      content: { count: steps.length },
      canonical: { kind: "plan_updated", ...(explanation ? { explanation } : {}), steps },
      runner: { nativeSessionId: "native-checklist" }
    }
  };
}

/** Reports a checklist twice and ends with one item still open. */
function checklistRunner(): AgentRunner {
  return {
    async getCapabilities() {
      return { runnerKind: "claude_code", settings: { models: [], defaultSettings: {} } };
    },
    validateInputParts() {},
    async *run() {
      yield checklistEvent([{ step: "Read", status: "in_progress" }, { step: SECRET_ITEM, status: "pending" }], "First pass");
      yield checklistEvent([{ step: "Read", status: "completed" }, { step: SECRET_ITEM, status: "in_progress" }]);
      yield { type: "run_succeeded", message: "done" };
    },
    async cancel() {}
  };
}

async function startedSession(overrides: Parameters<typeof config>[0] = {}) {
  const serviceConfig = await config(overrides);
  const workspace = await registerWorkspaceOffline(serviceConfig);
  const server = await buildServer({ config: serviceConfig, runners: { claude_code: checklistRunner() } });
  const headers = serviceConfig.authToken ? { authorization: `Bearer ${serviceConfig.authToken}` } : undefined;
  const created = await server.app.inject({
    method: "POST", url: "/api/agent-sessions", headers, payload: { workspaceId: workspace.id, runnerKind: "claude_code" }
  });
  const sessionId: string = created.json().session.id;
  await server.app.inject({ method: "POST", url: `/api/agent-sessions/${sessionId}/turns`, headers, payload: { message: "go" } });
  await waitForSession({ inject: (input) => server.app.inject({ ...input, headers }) }, sessionId, "idle");
  return { serviceConfig, server, sessionId, headers };
}

describe("boundedTurnChecklist", () => {
  it("keeps the live event's caps and flags a list cut short", () => {
    const steps = Array.from({ length: 51 }, (_, index): CanonicalPlanStep => ({ step: `Step ${index}`, status: "pending" }));
    const bounded = boundedTurnChecklist({ steps }, "2026-11-22T00:00:00.000Z");
    expect(bounded.items).toHaveLength(50);
    expect(bounded.truncated).toBe(true);
    expect(bounded.explanation).toBeNull();
    expect(boundedTurnChecklist({ steps: steps.slice(0, 50) }, "t").truncated).toBe(false);
  });

  it("cuts long text on a code-point boundary, never through an emoji", () => {
    const text = `${"a".repeat(999)}🧪 trailing`;
    const bounded = boundedTurnChecklist({ explanation: text, steps: [{ step: text, status: "completed" }] }, "t");
    expect(bounded.items[0]?.text).toBe("a".repeat(999));
    expect(bounded.explanation).toBe("a".repeat(999));
    const fits = `${"a".repeat(998)}🧪`;
    expect(boundedTurnChecklist({ steps: [{ step: fits, status: "pending" }] }, "t").items[0]?.text).toBe(fits);
  });

  it("stores the text the live event carried, cut at the same place", () => {
    const text = `${"a".repeat(999)}🧪 trailing`;
    const event = checklistEvent([{ step: text, status: "completed" }], text);
    if (event.type !== "agent_activity") throw new Error("expected an activity");
    const live = codingEventFromRunnerActivity({ sessionId: "s", turnId: "t", runnerKind: "codex", activity: event.activity });
    const stored = boundedTurnChecklist({ explanation: text, steps: [{ step: text, status: "completed" }] }, "t");
    expect(live?.payload).toMatchObject({
      explanation: stored.explanation,
      plan: [{ step: stored.items[0]?.text, status: "completed" }]
    });
  });

  it("drops items with no text", () => {
    expect(boundedTurnChecklist({ steps: [{ step: "", status: "pending" }] }, "t").items).toEqual([]);
  });
});

describe("turnChecklistsForSession", () => {
  it("returns the latest turns that have a checklist, oldest first, up to the cap", () => {
    const checklist = { explanation: null, items: [], truncated: false, updatedAt: "t" };
    const turns: AgentSessionTurn[] = Array.from({ length: TURN_CHECKLIST_READ_LIMIT + 2 }, (_, index) => ({
      id: `turn-${index}`, sessionId: "session-1", status: "succeeded", startedAt: "t",
      inputTokens: 0, outputTokens: 0, totalTokens: 0,
      ...(index === 5 ? {} : { checklist })
    }));
    turns.push({ ...turns[0]!, id: "other", sessionId: "session-2", checklist });
    const read = turnChecklistsForSession(turns, "session-1");
    expect(read).toHaveLength(TURN_CHECKLIST_READ_LIMIT);
    expect(read[0]?.turnId).toBe("turn-1");
    expect(read.at(-1)?.turnId).toBe(`turn-${TURN_CHECKLIST_READ_LIMIT + 1}`);
    expect(read.some((entry) => entry.turnId === "turn-5" || entry.turnId === "other")).toBe(false);
  });
});

describe("stored turn checklists", () => {
  it("keeps a settled turn's last checklist, unfinished items included, across a restart", async () => {
    const { serviceConfig, server, sessionId } = await startedSession();
    const read = await server.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}/checklists` });
    expect(read.statusCode).toBe(200);
    const [stored] = read.json().checklists;
    expect(read.json().checklists).toHaveLength(1);
    expect(stored).toMatchObject({
      explanation: null,
      items: [{ text: "Read", status: "completed" }, { text: SECRET_ITEM, status: "in_progress" }],
      truncated: false
    });
    expect(typeof stored.turnId).toBe("string");
    await server.durableSessions.flush();
    const onDisk = JSON.parse(await readFile(join(serviceConfig.stateDir, "sessions", `${sessionId}.json`), "utf8"));
    expect(onDisk.schemaVersion).toBe(3);
    expect(onDisk.session.checklist).toBeUndefined();
    await server.app.close();

    const restarted = await buildServer({ config: serviceConfig, runners: { claude_code: checklistRunner() } });
    const reread = await restarted.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}/checklists` });
    expect(reread.json().checklists).toEqual([stored]);
    await restarted.app.close();
  });

  it("keeps checklist text out of session lists, the status snapshot's sessions, and the audit log", async () => {
    const { serviceConfig, server, sessionId } = await startedSession();
    const list = await server.app.inject({ method: "GET", url: "/api/agent-sessions" });
    expect(JSON.stringify(list.json())).not.toContain(SECRET_ITEM);
    const single = await server.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}` });
    expect(JSON.stringify(single.json())).not.toContain(SECRET_ITEM);
    const status = await server.app.inject({ method: "GET", url: "/api/status" });
    // The live event still rides the recent-event replay; the session fields never carry the stored one.
    const sessions = status.json().sessions;
    expect(sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: sessionId })]));
    expect(JSON.stringify(sessions)).not.toContain(SECRET_ITEM);
    await server.app.close();
    const audit = await readFile(join(serviceConfig.stateDir, "audit-log.json"), "utf8").catch(() => "");
    expect(audit).not.toContain(SECRET_ITEM);
  });

  it("gates the read like the transcript and answers 404 for an unknown session", async () => {
    const { server, sessionId, headers } = await startedSession({ requireAuth: true, authToken: "secret-token" });
    const refused = await server.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}/checklists` });
    expect(refused.statusCode).toBe(401);
    const allowed = await server.app.inject({ method: "GET", url: `/api/agent-sessions/${sessionId}/checklists`, headers });
    expect(allowed.statusCode).toBe(200);
    const unknown = await server.app.inject({ method: "GET", url: "/api/agent-sessions/agent-session-missing/checklists", headers });
    expect(unknown.statusCode).toBe(404);
    await server.app.close();
  });
});
