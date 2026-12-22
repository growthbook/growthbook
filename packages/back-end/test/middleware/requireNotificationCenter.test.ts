import { Request, Response } from "express";
import type { OrganizationInterface } from "shared/types/organization";
import type { Context } from "back-end/src/models/BaseModel";
import {
  notificationCenterOnFor,
  requireNotificationCenter,
} from "back-end/src/middleware/requireNotificationCenter";
import { getBackendFeatureValue } from "back-end/src/services/growthbook";

jest.mock("back-end/src/services/growthbook", () => ({
  getBackendFeatureValue: jest.fn(() => false),
  getTrustedOrgAttributes: (org: { id: string }) => ({ org: org.id }),
}));

const orgFlag = getBackendFeatureValue as jest.Mock;
const org = { id: "org_1" } as OrganizationInterface;

function gbWith(flags: Record<string, boolean>) {
  return {
    getFeatureValue: (key: string, fallback: boolean) => flags[key] ?? fallback,
  };
}

beforeEach(() => {
  orgFlag.mockReset();
  orgFlag.mockReturnValue(false);
});

describe("requireNotificationCenter", () => {
  function run(req: Record<string, unknown>) {
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const next = jest.fn();
    requireNotificationCenter(
      req as unknown as Request,
      { status } as unknown as Response,
      next,
    );
    return { status, json, next };
  }

  it("passes the request on while the flag is on", () => {
    const { status, next } = run({
      gb: gbWith({ "approvals-and-notifications-v3": true }),
    });
    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("answers not found while the flag is off", () => {
    const { status, json, next } = run({
      gb: gbWith({ "approvals-and-notifications-v3": false }),
      organization: org,
    });
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({ status: 404, message: "Not found" });
    expect(orgFlag).not.toHaveBeenCalled();
  });

  it("answers not found without a flag client or an organization", () => {
    const { status, next } = run({});
    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(404);
  });
});

describe("notificationCenterOnFor", () => {
  const contextWith = (req: Record<string, unknown> | undefined) =>
    ({ org, req }) as unknown as Context;

  it("asks the signed-in user's flag client, as the review routes do", () => {
    orgFlag.mockReturnValue(true);
    expect(
      notificationCenterOnFor(
        contextWith({
          gb: gbWith({ "approvals-and-notifications-v3": false }),
        }),
      ),
    ).toBe(false);
    expect(
      notificationCenterOnFor(
        contextWith({ gb: gbWith({ "approvals-and-notifications-v3": true }) }),
      ),
    ).toBe(true);
    expect(orgFlag).not.toHaveBeenCalled();
  });

  it("asks for the organization when the request has no flag client", () => {
    orgFlag.mockReturnValue(true);
    expect(notificationCenterOnFor(contextWith({ headers: {} }))).toBe(true);
    expect(orgFlag).toHaveBeenCalledWith(
      "approvals-and-notifications-v3",
      false,
      {
        org: "org_1",
      },
    );
    orgFlag.mockReturnValue(false);
    expect(notificationCenterOnFor(contextWith(undefined))).toBe(false);
  });
});
