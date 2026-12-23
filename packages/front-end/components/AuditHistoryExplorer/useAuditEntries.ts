import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AuditInterface,
  AuditUserApiKey,
  AuditUserLoggedIn,
  AuditUserSystem,
} from "shared/types/audit";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useAuth } from "@/services/auth";
import {
  AuditDiffConfig,
  AuditEventMarker,
  AuditUserInfo,
  CoarsenedAuditEntry,
  GroupByOption,
} from "@/components/AuditHistoryExplorer/types";
import { formatEventLabel } from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";

export const PAGE_LIMIT = 50;

interface RawAuditEntry<T> {
  id: string;
  event: string;
  dateCreated: Date;
  user: AuditInterface["user"];
  preSnapshot: T | null;
  postSnapshot: T | null;
}

/**
 * Derives a human-readable label from an unknown event name.
 * e.g. "experiment.launchChecklist.updated" → "Launch checklist updated"
 */

function getAuthorKey(user: AuditInterface["user"]): string {
  if ("system" in user && (user as AuditUserSystem).system) return "system";
  if ("apiKey" in user) {
    const key = user as AuditUserApiKey;
    return `apikey:${key.apiKey}:${key.requestedBy?.id ?? ""}`;
  }
  return `user:${(user as AuditUserLoggedIn).id}`;
}

function toAuditUserInfo(user: AuditInterface["user"]): AuditUserInfo {
  if ("system" in user && (user as AuditUserSystem).system) {
    return { type: "system" };
  }
  if ("apiKey" in user) {
    const key = user as AuditUserApiKey;
    return {
      type: "apikey",
      apiKey: key.apiKey,
      id: key.id,
      name: key.name,
      email: key.email,
      requestedBy: key.requestedBy,
      assumedRole: key.assumedRole,
    };
  }
  const u = user as AuditUserLoggedIn;
  return { type: "user", id: u.id, email: u.email, name: u.name };
}

function getTimeBucketKey(date: Date, groupBy: GroupByOption): string {
  const d = new Date(date);
  if (groupBy === "day") {
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }
  if (groupBy === "hour") {
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
  }
  // minute (default)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}-${d.getMinutes()}`;
}

function coarsenEntries<T>(
  entries: RawAuditEntry<T>[],
  groupBy: GroupByOption,
): CoarsenedAuditEntry<T>[] {
  if (!entries.length) return [];

  const result: CoarsenedAuditEntry<T>[] = [];

  // Process oldest-first for proper pre/post chaining; we'll reverse for display
  const sorted = [...entries].sort(
    (a, b) => a.dateCreated.getTime() - b.dateCreated.getTime(),
  );

  let current: CoarsenedAuditEntry<T> | null = null;
  let currentAuthorKey = "";
  let currentBucketKey = "";
  let currentEvent = "";

  for (const entry of sorted) {
    if (!entry.postSnapshot) {
      // Snapshot data missing/unparseable — surface as a standalone failed entry
      // so the warning UI can be shown, rather than silently dropping it.
      if (current) {
        result.push(current);
        current = null;
        currentAuthorKey = "";
        currentBucketKey = "";
        currentEvent = "";
      }
      result.push({
        id: entry.id,
        rawIds: [entry.id],
        event: entry.event,
        dateStart: entry.dateCreated,
        dateEnd: entry.dateCreated,
        user: toAuditUserInfo(entry.user),
        preSnapshot: entry.preSnapshot,
        postSnapshot: null,
        rawSnapshots: [{ pre: entry.preSnapshot, post: null }],
        count: 1,
      });
      continue;
    }

    const authorKey = getAuthorKey(entry.user);
    const bucketKey = getTimeBucketKey(entry.dateCreated, groupBy);
    const groupKey = `${bucketKey}||${authorKey}||${entry.event}`;
    const prevGroupKey = `${currentBucketKey}||${currentAuthorKey}||${currentEvent}`;

    if (current && groupKey === prevGroupKey) {
      // Merge into current group — update post to latest, extend date range
      current.postSnapshot = entry.postSnapshot;
      current.dateEnd = entry.dateCreated;
      current.event = entry.event;
      current.rawIds.push(entry.id);
      current.rawSnapshots.push({
        pre: entry.preSnapshot,
        post: entry.postSnapshot,
      });
      current.count += 1;
    } else {
      if (current) result.push(current);
      current = {
        id: entry.id,
        rawIds: [entry.id],
        event: entry.event,
        dateStart: entry.dateCreated,
        dateEnd: entry.dateCreated,
        user: toAuditUserInfo(entry.user),
        preSnapshot: entry.preSnapshot,
        postSnapshot: entry.postSnapshot,
        rawSnapshots: [{ pre: entry.preSnapshot, post: entry.postSnapshot }],
        count: 1,
      };
      currentAuthorKey = authorKey;
      currentBucketKey = bucketKey;
      currentEvent = entry.event;
    }
  }
  if (current) result.push(current);

  // Newest-first for display (like CompareRevisionsModal)
  return result.reverse();
}

function splitCoarsenedEntry<T>(
  entry: CoarsenedAuditEntry<T>,
  allRaw: RawAuditEntry<T>[],
): CoarsenedAuditEntry<T>[] {
  const raw = allRaw
    .filter((r) => entry.rawIds.includes(r.id))
    .sort((a, b) => a.dateCreated.getTime() - b.dateCreated.getTime());

  return raw
    .map((r, i) => {
      if (!r.postSnapshot) return null;
      const pre =
        i === 0 ? entry.preSnapshot : (raw[i - 1].postSnapshot ?? null);
      return {
        id: r.id,
        rawIds: [r.id],
        event: r.event,
        dateStart: r.dateCreated,
        dateEnd: r.dateCreated,
        user: toAuditUserInfo(r.user),
        preSnapshot: pre,
        postSnapshot: r.postSnapshot,
        rawSnapshots: [{ pre, post: r.postSnapshot }],
        count: 1,
      } as CoarsenedAuditEntry<T>;
    })
    .filter((e): e is CoarsenedAuditEntry<T> => e !== null)
    .reverse();
}

function parseDetails<T>(
  details: string | undefined,
  event: string,
): { pre: T | null; post: T | null } {
  if (!details) return { pre: null, post: null };
  try {
    const parsed = JSON.parse(details) as {
      pre?: T;
      post?: T;
    };
    // Create events only have `post`
    const isCreate = event.endsWith(".create") || event.endsWith(".created");
    return {
      pre: isCreate ? null : (parsed.pre ?? null),
      post: parsed.post ?? null,
    };
  } catch {
    return { pre: null, post: null };
  }
}

interface FetchPageResult<T> {
  parsed: RawAuditEntry<T>[];
  markers: AuditEventMarker[];
  /** All events from the API page, before any config filtering. */
  allEvents: AuditInterface[];
  total: number;
  nextCursor: string | null;
}

export interface UseAuditEntriesResult<T> {
  /** Coarsened entries sorted newest-first, ready for the left column. */
  entries: CoarsenedAuditEntry<T>[];
  /** Non-diffable event markers sorted newest-first, to be interleaved in the left column. */
  markers: AuditEventMarker[];
  /** All unfiltered AuditInterface events in API order, for the raw log tab. */
  allAuditEvents: AuditInterface[];
  loading: boolean;
  loadingAll: boolean;
  error: string | null;
  hasMore: boolean;
  total: number;
  loadMore: () => void;
  loadAll: () => Promise<void>;
  /** Fetches pages until at least `count` events are loaded, or none are left. */
  loadUntil: (count: number) => Promise<void>;
  refresh: () => Promise<void>;
  refreshing: boolean;
  /**
   * Expand a single coarsened entry back into its constituent raw entries.
   * Returns the replacement rows in newest-first order.
   */
  expandEntry: (entry: CoarsenedAuditEntry<T>) => CoarsenedAuditEntry<T>[];
  groupBy: GroupByOption;
  setGroupBy: (g: GroupByOption) => void;
}

export function useAuditEntries<T>(
  config: AuditDiffConfig<T>,
  entityId: string,
): UseAuditEntriesResult<T> {
  const { apiCall } = useAuth();

  const [groupBy, setGroupBy] = useLocalStorage<GroupByOption>(
    `audit:compare-events:${config.entityType}:groupBy`,
    config.defaultGroupBy ?? "minute",
  );
  const [rawEntries, setRawEntries] = useState<RawAuditEntry<T>[]>([]);
  const [rawMarkers, setRawMarkers] = useState<AuditEventMarker[]>([]);
  const [allAuditEvents, setAllAuditEvents] = useState<AuditInterface[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingAll, setLoadingAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const fetchPage = useCallback(
    async (cursorParam: string | null): Promise<FetchPageResult<T>> => {
      const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
      if (cursorParam) params.set("cursor", cursorParam);

      const res = await apiCall<{
        status: number;
        events: (AuditInterface & { dateCreated: string })[];
        total: number;
        nextCursor: string | null;
      }>(`/history/${config.entityType}/${entityId}?${params.toString()}`);

      const labelOnlyMap = new Map(
        (config.labelOnlyEvents ?? []).map((l) => [l.event, l]),
      );
      const allIncluded = new Set([
        ...config.includedEvents,
        ...labelOnlyMap.keys(),
      ]);
      const entityPrefix = `${config.entityType}.`;

      const ignored = new Set(config.ignoredEvents ?? []);
      const filtered = (res.events ?? []).filter(
        (e) =>
          !ignored.has(e.event) &&
          (allIncluded.has(e.event) ||
            (config.catchUnknownEventsAsLabels &&
              e.event.startsWith(entityPrefix))),
      );

      const parsed: RawAuditEntry<T>[] = [];
      const markers: AuditEventMarker[] = [];

      for (const e of filtered) {
        const labelOnlyEntry =
          labelOnlyMap.get(e.event) ??
          (config.catchUnknownEventsAsLabels && !allIncluded.has(e.event)
            ? {
                event: e.event,
                getLabel: () => formatEventLabel(e.event, config.entityType),
              }
            : undefined);
        if (labelOnlyEntry) {
          let details: Record<string, unknown> | null = null;
          try {
            details = e.details ? JSON.parse(e.details) : null;
          } catch {
            // ignore
          }
          markers.push({
            id: e.id,
            event: e.event,
            date: new Date(e.dateCreated),
            user: toAuditUserInfo(e.user),
            label: labelOnlyEntry.getLabel(details),
            alwaysVisible: labelOnlyEntry.alwaysVisible,
          });
        } else {
          const { pre, post } = parseDetails<T>(e.details, e.event);
          parsed.push({
            id: e.id,
            event: e.event,
            dateCreated: new Date(e.dateCreated),
            user: e.user,
            preSnapshot: pre,
            postSnapshot: post,
          });
        }
      }

      const allEvents: AuditInterface[] = (res.events ?? []).map((e) => ({
        ...e,
        dateCreated: new Date(e.dateCreated) as unknown as Date,
      })) as unknown as AuditInterface[];

      return {
        parsed,
        markers,
        allEvents,
        total: res.total,
        nextCursor: res.nextCursor,
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [apiCall, config.entityType, entityId],
  );

  // Initial load
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRawEntries([]);
    setRawMarkers([]);
    setAllAuditEvents([]);
    setCursor(null);
    setHasMore(false);
    setTotal(0);

    (async () => {
      try {
        const result = await fetchPage(null);
        if (cancelled || !isMounted.current) return;
        setRawEntries(result.parsed);
        setRawMarkers(result.markers);
        setAllAuditEvents(result.allEvents);
        setTotal(result.total);
        setCursor(result.nextCursor);
        setHasMore(!!result.nextCursor);
      } catch (e) {
        if (!cancelled && isMounted.current)
          setError("Failed to load history.");
      } finally {
        if (!cancelled && isMounted.current) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityId, config.entityType]);

  const loadMore = useCallback(() => {
    if (!cursor || loading || refreshing) return;
    setLoading(true);
    (async () => {
      try {
        const result = await fetchPage(cursor);
        if (!isMounted.current) return;
        setRawEntries((prev) => [...prev, ...result.parsed]);
        setRawMarkers((prev) => [...prev, ...result.markers]);
        setAllAuditEvents((prev) => [...prev, ...result.allEvents]);
        setCursor(result.nextCursor);
        setHasMore(!!result.nextCursor);
      } catch {
        if (isMounted.current) setError("Failed to load more history.");
      } finally {
        if (isMounted.current) setLoading(false);
      }
    })();
  }, [cursor, loading, refreshing, fetchPage]);

  const loadedCount = allAuditEvents.length;
  const loadUntil = useCallback(
    async (count: number) => {
      if (!hasMore || loadingAll || refreshing || loadedCount >= count) return;
      setLoadingAll(true);
      try {
        let nextCursor = cursor;
        const accumulated: RawAuditEntry<T>[] = [];
        const accumulatedMarkers: AuditEventMarker[] = [];
        const accumulatedRaw: AuditInterface[] = [];
        while (nextCursor && loadedCount + accumulatedRaw.length < count) {
          const result = await fetchPage(nextCursor);
          if (!isMounted.current) return;
          accumulated.push(...result.parsed);
          accumulatedMarkers.push(...result.markers);
          accumulatedRaw.push(...result.allEvents);
          nextCursor = result.nextCursor;
        }
        if (!isMounted.current) return;
        setRawEntries((prev) => [...prev, ...accumulated]);
        setRawMarkers((prev) => [...prev, ...accumulatedMarkers]);
        setAllAuditEvents((prev) => [...prev, ...accumulatedRaw]);
        setCursor(nextCursor);
        setHasMore(!!nextCursor);
      } catch {
        if (isMounted.current) setError("Failed to load more history.");
      } finally {
        if (isMounted.current) setLoadingAll(false);
      }
    },
    [cursor, hasMore, loadingAll, refreshing, fetchPage, loadedCount],
  );
  const loadAll = useCallback(() => loadUntil(Infinity), [loadUntil]);

  // Re-fetch page 1 in the background and replace state when done (no flush).
  const refresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const result = await fetchPage(null);
      if (!isMounted.current) return;
      setRawEntries(result.parsed);
      setRawMarkers(result.markers);
      setAllAuditEvents(result.allEvents);
      setTotal(result.total);
      setCursor(result.nextCursor);
      setHasMore(!!result.nextCursor);
      setError(null);
    } catch {
      if (isMounted.current) setError("Failed to refresh history.");
    } finally {
      if (isMounted.current) setRefreshing(false);
    }
  }, [refreshing, fetchPage]);

  const expandEntry = useCallback(
    (entry: CoarsenedAuditEntry<T>): CoarsenedAuditEntry<T>[] => {
      if (entry.count <= 1) return [entry];
      return splitCoarsenedEntry(entry, rawEntries);
    },
    [rawEntries],
  );

  const entries = useMemo(
    () => coarsenEntries(rawEntries, groupBy),
    [rawEntries, groupBy],
  );
  const markers = useMemo(
    () => [...rawMarkers].sort((a, b) => b.date.getTime() - a.date.getTime()),
    [rawMarkers],
  );

  return {
    entries,
    markers,
    allAuditEvents,
    loading,
    loadingAll,
    refreshing,
    error,
    hasMore,
    total,
    loadMore,
    loadAll,
    loadUntil,
    refresh,
    expandEntry,
    groupBy,
    setGroupBy,
  };
}
