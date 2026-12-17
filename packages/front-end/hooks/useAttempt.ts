import { useCallback, useState } from "react";

// Runs what a click asked for and keeps its failure, to show beside the control.
export function useAttempt() {
  const [error, setError] = useState<string | null>(null);
  const attempt = useCallback(async (run: () => Promise<unknown> | void) => {
    setError(null);
    try {
      await run();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  return { attempt, error, setError };
}
