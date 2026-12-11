import { Response } from "express";
import scimMiddleware from "back-end/src/scim/middleware/scimMiddleware";
import { BaseScimRequest } from "back-end/types/scim";

function run(overrides: {
  isJwtAuth?: boolean;
  apiKeyData?: {
    oauthClientId?: string;
    userId?: string;
    isVisualEditorKey?: boolean;
  };
}) {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { setHeader: jest.fn(), status } as unknown as Response;
  const next = jest.fn();
  const req = {
    get: () => undefined,
    isJwtAuth: overrides.isJwtAuth,
    organization: { id: "org" },
    context: {
      apiKeyData: overrides.apiKeyData,
      permissions: { canManageTeam: () => true },
    },
  } as unknown as BaseScimRequest;
  scimMiddleware(req, res, next);
  return {
    status: status.mock.calls[0]?.[0],
    detail: json.mock.calls[0]?.[0]?.detail,
    next,
  };
}

describe("scimMiddleware", () => {
  it.each([
    [
      "an OAuth token",
      { apiKeyData: { oauthClientId: "oac_1", userId: "u_admin" } },
    ],
    ["a signed-in session", { isJwtAuth: true }],
    [
      "the visual editor's key",
      // As authentication passes it: the stored role is gone, the marker stays
      { apiKeyData: { userId: "u_admin", isVisualEditorKey: true } },
    ],
  ])("refuses %s even when its member can manage the team", (_name, caller) => {
    const { status, detail, next } = run(caller);
    expect(status).toBe(403);
    expect(detail).toContain("SCIM requires an API key");
    expect(next).not.toHaveBeenCalled();
  });
});
