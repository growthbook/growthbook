import { Request, Response } from "express";
import { requireNotificationCenter } from "back-end/src/middleware/requireNotificationCenter";

describe("requireNotificationCenter", () => {
  function run(flags: Record<string, boolean> | null) {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const next = jest.fn();
    const gb = flags
      ? {
          getFeatureValue: (key: string, fallback: boolean) =>
            flags[key] ?? fallback,
        }
      : undefined;
    requireNotificationCenter(
      { gb } as unknown as Request,
      { status } as unknown as Response,
      next,
    );
    return { status, json, next };
  }

  it("passes the request on while the flag is on", () => {
    const { status, next } = run({ "notification-center": true });
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("answers not found while the flag is off", () => {
    const { status, json, next } = run({ "notification-center": false });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({ status: 404, message: "Not found" });
  });

  it("answers not found without a flag client", () => {
    const { status, next } = run(null);
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(404);
  });
});
