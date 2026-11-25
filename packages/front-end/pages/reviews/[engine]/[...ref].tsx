import { useEffect } from "react";
import { useRouter } from "next/router";
import { Box } from "@radix-ui/themes";
import useApi from "@/hooks/useApi";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import type {
  ReviewEngine,
  ReviewRequestView,
} from "@/components/Notifications/types";
import {
  reviewApiPath,
  reviewHref,
  splitFeatureRef,
} from "@/components/ReviewRequests/utils";
import Callout from "@/ui/Callout";

function parseRoute(
  engine: string | string[] | undefined,
  ref: string | string[] | undefined,
): { engine: ReviewEngine; ref: string } | null {
  const parts = (Array.isArray(ref) ? ref : ref ? [ref] : []).map((p) =>
    decodeURIComponent(p),
  );
  if (engine === "feature" && parts.length >= 2) {
    return { engine, ref: `${parts[0]}:${parts[1]}` };
  }
  if ((engine === "feature" || engine === "generic") && parts.length === 1) {
    return { engine, ref: parts[0] };
  }
  return null;
}

// Links sent before reviews moved into each entity page's Review & Publish
// tab: find the revision and go there, keeping what the link pointed at.
function Redirect({
  engine,
  refKey,
}: {
  engine: ReviewEngine;
  refKey: string;
}) {
  const router = useRouter();
  const { data, error } = useApi<{ review: ReviewRequestView }>(
    reviewApiPath(engine, refKey),
  );
  const view = data?.review;
  const href = view
    ? reviewHref(
        view.parent,
        engine === "feature"
          ? splitFeatureRef(refKey).version
          : view.versions.draft,
        {
          anchor:
            typeof router.query.anchor === "string"
              ? router.query.anchor
              : null,
          comment:
            typeof router.query.comment === "string"
              ? router.query.comment
              : (window.location.hash.match(/^#comment-(.+)$/)?.[1] ?? null),
        },
      )
    : null;
  useEffect(() => {
    if (href) void router.replace(href);
  }, [href]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error || (view && !href)) {
    return (
      <Box p="5">
        <Callout status="error">{error?.message ?? "Unknown review."}</Callout>
      </Box>
    );
  }
  return <LoadingSpinner />;
}

export default function ReviewRedirectPage() {
  const router = useRouter();
  const enabled = useNotificationCenter();
  if (!enabled) {
    return (
      <Box p="4" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Callout status="info">Reviews are not available.</Callout>
      </Box>
    );
  }
  if (!router.isReady) return <LoadingSpinner />;
  const parsed = parseRoute(router.query.engine, router.query.ref);
  if (!parsed) {
    return (
      <Box p="5">
        <Callout status="error">Unknown review.</Callout>
      </Box>
    );
  }
  return <Redirect engine={parsed.engine} refKey={parsed.ref} />;
}
