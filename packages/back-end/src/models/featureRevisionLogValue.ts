export function logPayload(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A bare comment, not JSON.
  }
  return {};
}

export function isResolvedChangeRequest(entry: {
  action: string;
  value?: string;
}): boolean {
  return (
    entry.action === "Requested Changes" &&
    logPayload(entry.value ?? "").resolved === true
  );
}
