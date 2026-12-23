import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_INTERVAL_MS,
  waitForUploadCheck,
} from "@/components/SavedGroups/RemoteSavedGroupUploadProgress";

const valid = { type: "valid", idCount: 3 };
const respond = (status: { type: string }) => ({ upload: { status } });

describe("waitForUploadCheck", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("keeps waiting through a few dropped checks", async () => {
    const apiCall = vi
      .fn()
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce(respond({ type: "pending" }))
      .mockResolvedValueOnce(respond(valid));
    const wait = waitForUploadCheck(apiCall, "grp_1", 2, () => false);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 4);
    await expect(wait).resolves.toEqual(valid);
  });

  it("gives up after five failed checks in a row", async () => {
    const apiCall = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
    const wait = waitForUploadCheck(apiCall, "grp_1", 2, () => false);
    const failed = expect(wait).rejects.toThrow("Failed to fetch");
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 5);
    await failed;
    expect(apiCall).toHaveBeenCalledTimes(5);
  });
});
