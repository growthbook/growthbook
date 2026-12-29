import { useEffect, useRef } from "react";

export function useRefetchOnChange(stamp: string, refetch: () => unknown) {
  const seen = useRef(stamp);
  useEffect(() => {
    if (seen.current === stamp) return;
    seen.current = stamp;
    void refetch();
  }, [stamp, refetch]);
}
