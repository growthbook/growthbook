// A proxy may answer the sign-in routes with HTML; that becomes an error with only status and message set
export async function readAuthJson<
  T extends { status: number; message?: string },
>(res: Response): Promise<T> {
  try {
    return await res.json();
  } catch {
    return {
      status: res.ok ? 500 : res.status,
      message:
        res.status === 429
          ? "Too many requests. Wait a few minutes and try again."
          : "An error occurred. Please try again.",
    } as T;
  }
}
