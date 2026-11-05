import { useEffect } from "react";
import { useRouter } from "next/router";
import { ACTIVE_DRAFT_STATUSES } from "shared/validators";
import type { ReviewEngine } from "@/components/Notifications/types";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import { reviewPath } from "./utils";

// Behind the notification center flag, an active draft's Review & Publish tab
// is its review page. Returns that page's path, or null to keep the tab.
// Landing on the tab another way (hash, remembered tab) goes there too.
export function useReviewHandoff({
  engine,
  refKey,
  status,
  onReviewTab,
  leaveReviewTab,
}: {
  engine: ReviewEngine;
  refKey: string | null;
  status: string | null;
  onReviewTab: boolean;
  leaveReviewTab: () => void;
}): string | null {
  const enabled = useNotificationCenter();
  const router = useRouter();
  const href =
    enabled &&
    refKey !== null &&
    (ACTIVE_DRAFT_STATUSES as readonly (string | null)[]).includes(status)
      ? reviewPath(engine, refKey)
      : null;

  useEffect(() => {
    if (!href || !onReviewTab) return;
    leaveReviewTab();
    void router.replace(href);
  }, [href, onReviewTab]); // eslint-disable-line react-hooks/exhaustive-deps

  return href;
}
