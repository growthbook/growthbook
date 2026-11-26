import { useEffect, useRef } from "react";

// What a part of the review keeps its own copy of (the draft, its logs) is
// refetched when the request changes elsewhere on the page.
export function useRefetchOnChange(stamp: string, refetch: () => unknown) {
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    void refetch();
  }, [stamp, refetch]);
}
