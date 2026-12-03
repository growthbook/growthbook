// Consecutive failed password checks allowed before each retry has to wait
export const FREE_PASSWORD_FAILURES = 5;
export const MAX_PASSWORD_RETRY_DELAY_SECONDS = 15 * 60;

// The wait doubles with each failure past the free ones, up to the cap
export function getPasswordRetryDelaySeconds(failures: number): number {
  if (failures < FREE_PASSWORD_FAILURES) return 0;
  return Math.min(
    2 ** (failures - FREE_PASSWORD_FAILURES),
    MAX_PASSWORD_RETRY_DELAY_SECONDS,
  );
}

export function formatRetryWait(seconds: number): string {
  if (seconds < 60) {
    return seconds === 1 ? "1 second" : `${seconds} seconds`;
  }
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}
