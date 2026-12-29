import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import {
  getPasswordAttemptKey,
  rememberPasswordDevice,
} from "back-end/src/services/passwordDevice";

jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  JWT_SECRET: "test-jwt-secret",
}));

const user = { id: "u_victim", minTokenDate: undefined };
const NOW = new Date("2026-06-01T12:00:00.500Z");

function makeReqRes(cookies: Record<string, unknown> = {}) {
  const req = { cookies, secure: false } as unknown as Request;
  const res = { cookie: jest.fn(), clearCookie: jest.fn() };
  return { req, res: res as unknown as Response, cookie: res.cookie };
}

// rememberPasswordDevice also stores the new value on req.cookies
function rememberedReq(userId: string, deviceId?: string) {
  const { req, res, cookie } = makeReqRes();
  rememberPasswordDevice(req, res, userId, deviceId);
  return { req, cookie };
}

describe("passwordDevice", () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it("uses the account-wide key without a device cookie", () => {
    expect(getPasswordAttemptKey(makeReqRes().req, user)).toBe("u_victim");
  });

  it("gives a remembered browser its own key", () => {
    const { req, cookie } = rememberedReq("u_victim");
    expect(cookie).toHaveBeenCalledWith(
      "AUTH_PASSWORD_DEVICE",
      expect.any(String),
      expect.objectContaining({ httpOnly: true, path: "/auth" }),
    );
    expect(getPasswordAttemptKey(req, user)).toMatch(
      /^u_victim:[0-9a-f-]{36}$/,
    );
  });

  it("keys a given device id the same way every time", () => {
    const first = getPasswordAttemptKey(
      rememberedReq("u_victim", "abc").req,
      user,
    );
    const second = getPasswordAttemptKey(
      rememberedReq("u_victim", "abc").req,
      user,
    );
    expect(first).toBe("u_victim:abc");
    expect(second).toBe(first);
  });

  it("ignores another user's device cookie", () => {
    const { req } = rememberedReq("u_other");
    expect(getPasswordAttemptKey(req, user)).toBe("u_victim");
  });

  it.each([
    ["garbage", "not-a-jwt"],
    [
      "a wrong secret",
      jwt.sign({}, "wrong-secret", {
        audience: "growthbook-password-device",
        subject: "u_victim",
        jwtid: "x",
      }),
    ],
    [
      "a session token's audience",
      jwt.sign({}, "test-jwt-secret", {
        audience: "https://api.growthbook.io",
        subject: "u_victim",
        jwtid: "x",
      }),
    ],
    [
      "no jti",
      jwt.sign({}, "test-jwt-secret", {
        audience: "growthbook-password-device",
        subject: "u_victim",
      }),
    ],
    ["a JSON cookie", { sub: "u_victim", jti: "x" }],
  ])("ignores a cookie with %s", (_, value) => {
    const { req } = makeReqRes({ AUTH_PASSWORD_DEVICE: value });
    expect(getPasswordAttemptKey(req, user)).toBe("u_victim");
  });

  it("ignores an expired device cookie", () => {
    const { req } = rememberedReq("u_victim");
    jest.setSystemTime(new Date(NOW.getTime() + 366 * 24 * 60 * 60 * 1000));
    expect(getPasswordAttemptKey(req, user)).toBe("u_victim");
  });

  it("ignores device cookies issued before a password reset or change", () => {
    const { req } = rememberedReq("u_victim");
    const revoked = {
      id: "u_victim",
      minTokenDate: new Date(NOW.getTime() + 1000),
    };
    expect(getPasswordAttemptKey(req, revoked)).toBe("u_victim");
  });

  it("keeps a device cookie issued in the same second as the revocation", () => {
    const { req } = rememberedReq("u_victim");
    const sameSecond = {
      id: "u_victim",
      minTokenDate: new Date(NOW.getTime() + 400),
    };
    expect(getPasswordAttemptKey(req, sameSecond)).toMatch(/^u_victim:/);
  });
});
