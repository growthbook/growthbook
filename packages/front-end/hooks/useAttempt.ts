import { useCallback, useState } from "react";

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
