import { isEqual, omit } from "lodash";
import type { Context } from "back-end/src/models/BaseModel";
import type { EventReach } from "back-end/src/events/relatedEntities";

// Bare ids can collide across entity types.
export function entityKey(entityType: string, id: string): string {
  return `${entityType}:${id}`;
}

// Owner key for a holdout linkage write's deferred `config.newLinkage` event.
// Keyed by the WRITE (holdout plus the item whose publish caused it), not the
// holdout: a release can link several items to one holdout, and rewinding one
// must not silence the others' events.
export const holdoutLinkageOwner = (
  holdoutId: string,
  itemKey?: string,
): string =>
  entityKey("holdout", itemKey ? `${holdoutId}:${itemKey}` : holdoutId);

export type DeferredEventBuffer = {
  entries: Array<{ owner: string; emit: () => Promise<unknown> }>;
  closed?: boolean;
  restored: Set<string>;
  // Pending scans for features that use an updated value; each event waits on its scan, so close waits for these.
  pending?: Promise<unknown>[];
};

export function trackPendingEmit(context: Context, work: Promise<unknown>) {
  const buffer = captureEventBuffer(context);
  if (buffer) (buffer.pending ??= []).push(work.catch(() => undefined));
}

// Loops because settling one lookup can start another.
export async function drainPendingEmits(buffer: DeferredEventBuffer) {
  while (buffer.pending?.length) {
    await Promise.all(buffer.pending.splice(0));
  }
}

export function bulkPublishFields(context: Context): {
  bulkPublishId?: string;
} {
  return context.bulkPublishId ? { bulkPublishId: context.bulkPublishId } : {};
}

// Capture the open landing's buffer at write time.
export function captureEventBuffer(
  context: Context,
): DeferredEventBuffer | null {
  const buffer = context.bulkPublishDeferredEvents;
  return buffer && !buffer.closed ? buffer : null;
}

export async function emitOrDeferBulkPublishEvent(
  emit: () => Promise<unknown>,
  entityId: string,
  // Explicitly nullable so every caller captures at write time.
  captured: DeferredEventBuffer | null,
): Promise<void> {
  if (captured && !captured.closed) {
    captured.entries.push({ owner: entityId, emit });
    return;
  }
  // Late events emit only when compensation did not restore this document.
  if (captured?.closed) {
    if (captured.restored.has(entityId)) return;
    await emit();
    return;
  }
  await emit();
}

// Sends a Saved Group, Constant or Config update's event once its reach is
// known, deferring during a bulk-publish commit; none when only `dateUpdated`
// changed.
export function updatedEventEmitter<T extends object>(
  context: Context,
  key: string,
  previous: T,
  current: T,
  log: (reach: EventReach) => Promise<unknown>,
): ((reach: EventReach) => Promise<void>) | undefined {
  if (
    isEqual(omit(previous, ["dateUpdated"]), omit(current, ["dateUpdated"]))
  ) {
    return undefined;
  }
  const buffer = captureEventBuffer(context);
  return (reach) => emitOrDeferBulkPublishEvent(() => log(reach), key, buffer);
}
