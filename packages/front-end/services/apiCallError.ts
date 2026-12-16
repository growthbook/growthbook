import { apiErrorRegistry } from "shared/validators";

// Thrown by apiCall so callers can read the structured code/details off a failed response.
export class ApiCallError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly details?: unknown;
  // The request flag that gets past this failure, for callers allowed to send it.
  readonly override?: string;
  readonly status?: number;

  constructor(
    responseData: {
      status?: number;
      message?: string;
      code?: string;
      details?: unknown;
      override?: string;
      status?: number;
    },
    fallbackMessage = "There was an error",
  ) {
    super(responseData.message || fallbackMessage);
    this.name = "ApiCallError";
    this.status = responseData.status;
    this.code = responseData.code;
    this.details = responseData.details;
    this.override = responseData.override;
    this.status = responseData.status;
  }
}

export function isNotFoundError(e: unknown): boolean {
  return e instanceof ApiCallError && e.status === 404;
}

// Technical context for an error message, shown collapsed so users can share it.
export function getErrorDetails(e: unknown): string | null {
  if (!(e instanceof ApiCallError) || e.code !== "custom_hook_error") {
    return null;
  }
  const parsed = apiErrorRegistry.custom_hook_error.detailsSchema.safeParse(
    e.details,
  );
  if (!parsed.success) return null;

  const blocks = parsed.data.hooks
    .map((hook) => {
      const lines: string[] = [];
      if (!hook.rejected) lines.push(hook.stack || hook.message);
      if (hook.log) lines.push(`Console output:\n${hook.log}`);
      return lines.length
        ? [`Hook: ${hook.hookName}`, ...lines].join("\n")
        : "";
    })
    .filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : null;
}
