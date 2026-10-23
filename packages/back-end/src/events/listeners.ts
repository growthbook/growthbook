import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";

// In-process consumers of saved events, run by the eventCreated job next to
// webhooks and Slack. They also run for events saved with notify: false.
export interface EventListener {
  name: string;
  events: readonly string[] | ((eventName: string) => boolean);
  handle(event: EventInterface, context: Context): Promise<void>;
}

const listeners = new Map<string, EventListener>();

export function registerEventListener(listener: EventListener): void {
  if (listeners.has(listener.name)) {
    throw new Error(`Event listener "${listener.name}" registered twice`);
  }
  listeners.set(listener.name, listener);
}

function listensTo(listener: EventListener, eventName: string): boolean {
  return typeof listener.events === "function"
    ? listener.events(eventName)
    : listener.events.includes(eventName);
}

export function getEventListeners(eventName: string): EventListener[] {
  return [...listeners.values()].filter((l) => listensTo(l, eventName));
}

export function hasEventListener(eventName: string): boolean {
  return getEventListeners(eventName).length > 0;
}
