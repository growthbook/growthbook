import { useEffect, useRef } from "react";
import { useRouter } from "next/router";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";

// Keeps the version on screen and the URL's `v` matching, whichever changes.
export function useFeatureVersionUrl({
  featureId,
  version,
  setVersion,
  revisionList,
}: {
  featureId: string;
  version: number | null;
  setVersion: (version: number) => void;
  revisionList: MinimalFeatureRevisionInterface[] | undefined;
}) {
  const router = useRouter();
  const queryV = router.query.v;

  // The URL trails a version change, so each `v` is followed once: a refresh
  // of the list in between must not bring back the version just left.
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (!router.isReady || queryV === undefined) return;
    const url = `${featureId}:${queryV}`;
    if (followed.current === url) return;
    const parsed = parseInt(String(queryV), 10);
    if (isNaN(parsed)) return;
    if (parsed === version) {
      followed.current = url;
    } else if (revisionList?.some((r) => r.version === parsed)) {
      followed.current = url;
      setVersion(parsed);
    }
  }, [queryV, revisionList]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (version === null || !router.isReady) return;
    if (queryV === String(version)) return;
    const isCorrection =
      queryV !== undefined &&
      !revisionList?.some((r) => r.version === parseInt(String(queryV), 10));
    const method =
      queryV === undefined || isCorrection ? router.replace : router.push;
    // Read the live hash rather than router.asPath: review sub-tab changes
    // update the hash via replaceState (useURLHash), which the Next router
    // doesn't observe — asPath would resurrect a stale hash here.
    const hash =
      (typeof window !== "undefined"
        ? window.location.hash.slice(1)
        : new URL(router.asPath, "http://x").hash.slice(1)) || undefined;
    void method(
      {
        pathname: router.pathname,
        query: { ...router.query, v: version },
        hash,
      },
      undefined,
      { shallow: true },
    );
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
}
