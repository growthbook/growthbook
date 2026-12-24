import type { EventInterface } from "shared/types/events/event";
import type { Context } from "back-end/src/models/BaseModel";

// Listeners also run for events saved with notify: false. A listener that
// throws runs again on its own later, so handle must be safe to repeat for one
// event.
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
