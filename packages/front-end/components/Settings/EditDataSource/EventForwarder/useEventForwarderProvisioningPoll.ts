import { useCallback, useEffect, useRef, useState } from "react";
import { EventForwarderStatusResponse } from "shared/validators";
import { useAuth } from "@/services/auth";

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 10 * 60 * 1000;
const BACKLOG_POLL_INTERVAL_MS = 15000;
const ERROR_POLL_INTERVAL_MS = 60000;

export const PROVISIONING_TIMEOUT_MESSAGE =
  "Provisioning timed out. Try editing the Event Forwarder to retry.";

type StatusPollResult = EventForwarderStatusResponse;

function isTerminalErrorStatus(status: string | undefined): boolean {
  return status === "error" || status === "schema_update_error";
}

// `canPoll`: the status endpoint needs edit access, so viewers skip it.
export function useEventForwarderProvisioningPoll({
  datasourceId,
  status,
  canPoll,
  onRefresh,
}: {
  datasourceId: string;
  status: string | undefined;
  canPoll: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { apiCall } = useAuth();
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [taskErrors, setTaskErrors] =
    useState<EventForwarderStatusResponse["taskErrors"]>();
  const [backlogCount, setBacklogCount] = useState(0);
  const [replaying, setReplaying] = useState(false);
  const [replayedCount, setReplayedCount] = useState(0);
  const [erroredAt, setErroredAt] = useState<string | null>(null);
  // When this client last got a status response (ms).
  const [lastPolledAt, setLastPolledAt] = useState<number | null>(null);
  // A restart's replay can outlast the timeout; it counts from the last
  // report that wrote more, so a stuck replay still times out.
  const lastReplayingAtRef = useRef(0);
  const lastReplayedCountRef = useRef(-1);
  const refreshedStatusRef = useRef<string | null>(null);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const isPending = status === "pending";
  const isError = isTerminalErrorStatus(status) || pollTimedOut;

  const fetchConnectorStatus = useCallback(async () => {
    const result = await apiCall<StatusPollResult>(
      `/datasource/${datasourceId}/event-forwarder/status`,
    );
    if (result.taskErrors?.length) {
      setTaskErrors(result.taskErrors);
    }
    setBacklogCount(result.backlogCount ?? 0);
    setReplaying(!!result.replaying);
    setReplayedCount(result.replayedCount ?? 0);
    setErroredAt(result.erroredAt ?? null);
    setLastPolledAt(Date.now());
    if (
      result.replaying &&
      (result.replayedCount ?? 0) > lastReplayedCountRef.current
    ) {
      lastReplayedCountRef.current = result.replayedCount ?? 0;
      lastReplayingAtRef.current = Date.now();
    }
    await onRefreshRef.current();
  }, [apiCall, datasourceId]);

  useEffect(() => {
    if (!canPoll || !isPending) {
      return;
    }

    setPollTimedOut(false);
    lastReplayingAtRef.current = 0;
    lastReplayedCountRef.current = -1;

    const startTime = Date.now();

    const poll = async () => {
      try {
        await fetchConnectorStatus();
      } catch {
        // Keep polling; terminal errors surface via persisted status.
      }
    };

    void poll();
    const intervalId = window.setInterval(() => {
      const since = Math.max(startTime, lastReplayingAtRef.current);
      if (Date.now() - since > POLL_TIMEOUT_MS) {
        setPollTimedOut(true);
        window.clearInterval(intervalId);
        return;
      }
      void poll();
    }, POLL_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [canPoll, fetchConnectorStatus, isPending]);

  // Once per settled status: a ready forwarder can still have failed writes
  // that only the status sync records.
  useEffect(() => {
    if (!canPoll || (status !== "ready" && !isTerminalErrorStatus(status))) {
      return;
    }

    const refreshKey = `${datasourceId}:${status}`;
    if (refreshedStatusRef.current === refreshKey) {
      return;
    }
    refreshedStatusRef.current = refreshKey;

    void fetchConnectorStatus().catch(() => {
      // Persisted status remains the source of truth for display.
    });
  }, [canPoll, datasourceId, fetchConnectorStatus, status]);

  // Keeps the parked count current:
  // - errored: the backlog grows
  // - ready: a replay shrinks it
  const hasBacklog = backlogCount > 0;
  const backlogPollMs = !canPoll
    ? null
    : status === "error"
      ? ERROR_POLL_INTERVAL_MS
      : status === "ready" && hasBacklog
        ? BACKLOG_POLL_INTERVAL_MS
        : null;
  useEffect(() => {
    if (backlogPollMs === null) {
      return;
    }
    const intervalId = window.setInterval(() => {
      void fetchConnectorStatus().catch(() => {
        // The next tick retries.
      });
    }, backlogPollMs);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [fetchConnectorStatus, backlogPollMs]);

  useEffect(() => {
    if (status === "pending") {
      setPollTimedOut(false);
      setTaskErrors(undefined);
      refreshedStatusRef.current = null;
    }
  }, [status]);

  return {
    isProvisioning: isPending && !pollTimedOut,
    isError,
    pollTimedOut,
    taskErrors,
    backlogCount,
    replaying: isPending && replaying,
    replayedCount,
    erroredAt,
    lastPolledAt,
  };
}
