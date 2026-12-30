// A log entry's structured value; one that isn't JSON is a bare comment.
export function logPayload(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not structured JSON.
  }
  return {};
}

// Whether a change request's entry was marked resolved by its reviewer.
export function isResolvedChangeRequest(entry: {
  action: string;
  value?: string;
}): boolean {
  return (
    entry.action === "Requested Changes" &&
    logPayload(entry.value ?? "").resolved === true
  );
}
