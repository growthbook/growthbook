import { useEffect, useRef, useState } from "react";

const ACTIVITY = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
];

// True once there's been no input for `idleMs`; false again on the next input.
export default function useIdle(idleMs: number): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), idleMs);
    let last = 0;
    const active = () => {
      const now = Date.now();
      // pointermove fires constantly; restarting the timer once a second is enough.
      if (now - last < 1000) return;
      last = now;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), idleMs);
      setIdle(false);
    };
    ACTIVITY.forEach((e) =>
      window.addEventListener(e, active, { passive: true }),
    );
    return () => {
      window.clearTimeout(timer);
      ACTIVITY.forEach((e) => window.removeEventListener(e, active));
    };
  }, [idleMs]);
  return idle;
}

// For polling that stops while idle: refetch once when someone's back.
export function useRefetchOnReturn(idle: boolean, refetch: () => unknown) {
  const wasIdle = useRef(idle);
  useEffect(() => {
    if (wasIdle.current && !idle) void refetch();
    wasIdle.current = idle;
  }, [idle, refetch]);
}
