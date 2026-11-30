import { randomUUID } from "node:crypto";
import type { EventBus } from "../events/EventBus";
import type { AgentSuggestionChangedPayload } from "../events/eventTypes";
import type { PlanTurnOutcome } from "../plans/ThreadPlanService";
import {
  TURN_SUGGESTION_SCHEMA_VERSION,
  turnSuggestionInputSchema,
  turnSuggestionRefusal,
  type TurnSuggestion,
  type TurnSuggestionInput
} from "./turnSuggestionModel";

export type TurnSuggestionPendingResult =
  | { kind: "recorded" }
  /** `reason` is one sentence naming the broken bound. */
  | { kind: "refused"; reason: string }
  | { kind: "unavailable" };

/**
 * Owns the one suggestion a session can show. A producer hands it a payload
 * while a turn runs; the service alone decides holding, publication, and
 * clearing. Only a succeeded turn publishes, the next turn's start clears, and
 * nothing is written to the session document: a restart loses it.
 *
 * The change event carries ids only. Clients read the text through the
 * authorized route.
 */
export class TurnSuggestionService {
  private readonly pending = new Map<string, { sessionId: string; source: string; input: TurnSuggestionInput }>();
  private readonly current = new Map<string, TurnSuggestion>();
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: {
    eventBus: Pick<EventBus, "publish" | "subscribe">;
    enabled(): boolean;
  }) {
    // Person turns and runner-started background turns both announce
    // themselves here, so the session service needs no call of its own.
    this.unsubscribe = deps.eventBus.subscribe((event) => {
      if (event.type !== "agent_turn_started") return;
      const payload = event.payload as { sessionId?: unknown; turnId?: unknown } | null;
      if (typeof payload?.sessionId === "string") this.turnStarted(payload.sessionId, payload.turnId);
    });
  }

  /** Validate a producer's payload and hold it for the turn. The last call wins. */
  setPending(sessionId: string, turnId: string, input: unknown, source = "agent_tool"): TurnSuggestionPendingResult {
    if (!this.deps.enabled()) return { kind: "unavailable" };
    const parsed = turnSuggestionInputSchema.safeParse(input);
    if (!parsed.success) return { kind: "refused", reason: turnSuggestionRefusal(parsed.error) };
    this.pending.set(turnId, { sessionId, source, input: parsed.data });
    return { kind: "recorded" };
  }

  /** Publish the turn's pending suggestion when it succeeded; drop it otherwise. */
  settle(sessionId: string, turnId: string, outcome: PlanTurnOutcome): void {
    const held = this.pending.get(turnId);
    this.pending.delete(turnId);
    if (!held || held.sessionId !== sessionId || outcome !== "succeeded" || !this.deps.enabled()) return;
    const suggestion: TurnSuggestion = {
      id: randomUUID(),
      sessionId,
      turnId,
      createdAt: new Date().toISOString(),
      source: held.source,
      ...held.input
    };
    this.current.set(sessionId, suggestion);
    this.publish(sessionId, suggestion.id);
  }

  /** The session's current suggestion, or null. Always null while the setting is off. */
  read(sessionId: string): TurnSuggestion | null {
    return this.deps.enabled() ? this.current.get(sessionId) ?? null : null;
  }

  /** Clear the current suggestion when the id still names it. Any other id is a no-op. */
  dismiss(sessionId: string, suggestionId: string): void {
    if (this.current.get(sessionId)?.id !== suggestionId) return;
    this.current.delete(sessionId);
    this.publish(sessionId, null);
  }

  /** Drop everything a deleted session holds. Publishes nothing. */
  closeSession(sessionId: string): void {
    this.current.delete(sessionId);
    this.dropPending(sessionId, undefined);
  }

  dispose(): void {
    this.unsubscribe();
  }

  private turnStarted(sessionId: string, turnId: unknown): void {
    // A turn that ended without settling must not leave its payload behind.
    this.dropPending(sessionId, turnId);
    if (!this.current.delete(sessionId)) return;
    this.publish(sessionId, null);
  }

  private dropPending(sessionId: string, exceptTurnId: unknown): void {
    for (const [turnId, held] of this.pending) {
      if (held.sessionId === sessionId && turnId !== exceptTurnId) this.pending.delete(turnId);
    }
  }

  private publish(sessionId: string, suggestionId: string | null): void {
    if (!this.deps.enabled()) return;
    const payload: AgentSuggestionChangedPayload = { schemaVersion: TURN_SUGGESTION_SCHEMA_VERSION, sessionId, suggestionId };
    this.deps.eventBus.publish("agent_suggestion_changed", payload);
  }
}
