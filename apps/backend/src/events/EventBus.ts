import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { AgentRoomEvent, AgentRoomEventType } from "./eventTypes";

export class EventBus {
  private readonly emitter = new EventEmitter();
  private readonly recent: AgentRoomEvent[] = [];

  constructor(private readonly maxRecentEvents = 200) {
    // Backend services and every `/api/events` socket each hold one listener,
    // so Node's default of 10 warns of a leak once a few clients connect.
    this.emitter.setMaxListeners(64);
  }

  publish<TPayload>(type: AgentRoomEventType, payload: TPayload): AgentRoomEvent<TPayload> {
    const event = this.createEvent(type, payload);
    this.recent.push(event);
    while (this.recent.length > this.maxRecentEvents) {
      this.recent.shift();
    }
    this.emitter.emit("event", event);
    return event;
  }

  /**
   * Broadcast without entering the replay buffer. For level signals whose
   * current value a REST read already returns: frequent updates would only
   * push replayable events out of the buffer.
   */
  publishLive<TPayload>(type: AgentRoomEventType, payload: TPayload): AgentRoomEvent<TPayload> {
    const event = this.createEvent(type, payload);
    this.emitter.emit("event", event);
    return event;
  }

  createTransient<TPayload>(type: AgentRoomEventType, payload: TPayload): AgentRoomEvent<TPayload> {
    return this.createEvent(type, payload);
  }

  subscribe(handler: (event: AgentRoomEvent) => void): () => void {
    this.emitter.on("event", handler);
    return () => this.emitter.off("event", handler);
  }

  getRecentEvents(limit = 100, options: { excludeTypes?: AgentRoomEventType[] } = {}): AgentRoomEvent[] {
    const excludedTypes = new Set(options.excludeTypes ?? []);
    const events = excludedTypes.size > 0 ? this.recent.filter((event) => !excludedTypes.has(event.type)) : this.recent;
    return events.slice(-limit);
  }

  private createEvent<TPayload>(type: AgentRoomEventType, payload: TPayload): AgentRoomEvent<TPayload> {
    return {
      id: randomUUID(),
      type,
      at: new Date().toISOString(),
      payload
    };
  }
}
