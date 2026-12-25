import { getUserByEmail } from "back-end/src/models/UserModel";
import { getInitialDataFromJWT, processJWT } from "back-end/src/services/auth";

// Not spread from requireActual: UserModel imports services/auth
jest.mock("back-end/src/models/UserModel", () => ({
  getUserByEmail: jest.fn(),
}));

describe("processJWT", () => {
  it("rejects a suspended user", async () => {
    (getUserByEmail as jest.Mock).mockResolvedValue({
      id: "u_1",
      email: "alice@example.com",
      suspended: true,
    });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    await processJWT(
      {
        user: { email: "alice@example.com" },
        headers: {},
        originalUrl: "/user",
      } as never,
      res as never,
      next,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});

describe("getInitialDataFromJWT", () => {
  it("prefers full name claim over given name", () => {
    const result = getInitialDataFromJWT({
      email: "alice@example.com",
      email_verified: true,
      given_name: "Alice",
      name: "Alice Johnson",
      iat: 12345,
      sub: "oidc-sub",
    });

    expect(result).toEqual({
      email: "alice@example.com",
      name: "Alice Johnson",
      verified: true,
      issuedAt: 12345,
      sub: "oidc-sub",
      mfa: false,
    });
  });

  it("reads MFA from the amr claim", () => {
    expect(
      getInitialDataFromJWT({ email: "a@example.com", amr: ["pwd", "mfa"] })
        .mfa,
    ).toBe(true);
    expect(
      getInitialDataFromJWT({ email: "a@example.com", amr: ["pwd"] }).mfa,
    ).toBe(false);
  });

  it("falls back to given name when full name is missing", () => {
    const result = getInitialDataFromJWT({
      email: "alice@example.com",
      email_verified: true,
      given_name: "Alice",
    });

    expect(result).toMatchObject({
      email: "alice@example.com",
      name: "Alice",
      verified: true,
    });
  });

  it("treats unverified or missing email_verified as not verified", () => {
    expect(
      getInitialDataFromJWT({
        email: "alice@example.com",
        email_verified: false,
      }).verified,
    ).toBe(false);

    expect(
      getInitialDataFromJWT({
        email: "alice@example.com",
      }).verified,
    ).toBe(false);
  });
});
