import { Response } from "express";
import scimMiddleware from "back-end/src/scim/middleware/scimMiddleware";
import { BaseScimRequest } from "back-end/types/scim";

const SIGN_IN_REFUSAL = "SCIM requires an API key";

function run(overrides: {
  isJwtAuth?: boolean;
  apiKeyData?: { oauthClientId?: string; userId?: string };
}) {
  const json = jest.fn();
  const res = {
    setHeader: jest.fn(),
    status: jest.fn().mockReturnValue({ json }),
  } as unknown as Response;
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
  return { detail: json.mock.calls[0]?.[0]?.detail as string | undefined };
}

describe("scimMiddleware", () => {
  it("refuses an OAuth token even when its member can manage the team", () => {
    const { detail } = run({
      apiKeyData: { oauthClientId: "oac_1", userId: "u_admin" },
    });
    expect(detail).toContain(SIGN_IN_REFUSAL);
  });

  it("refuses a signed-in session", () => {
    expect(run({ isJwtAuth: true }).detail).toContain(SIGN_IN_REFUSAL);
  });

  it("lets an API key through to the checks that follow", () => {
    expect(run({ apiKeyData: {} }).detail ?? "").not.toContain(SIGN_IN_REFUSAL);
  });
});
