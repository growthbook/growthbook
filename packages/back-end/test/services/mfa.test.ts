import mongoose from "mongoose";
import { AES, enc } from "crypto-js";
import {
  createUser,
  enableMfa,
  getUserById,
  startMfaEnrollment,
} from "back-end/src/models/UserModel";
import {
  assertMfaCode,
  encryptMfaSecret,
  generateRecoveryCodes,
  reencryptMfaSecret,
} from "back-end/src/services/mfa";
import { ENCRYPTION_KEY } from "back-end/src/util/secrets";
import { connectTestMongo, disconnectTestMongo } from "../test-helpers";

// RFC 6238 SHA-1 key; "287082" is its code at T=59s (step 1)
const RFC_KEY = Buffer.from("12345678901234567890", "ascii");
let n = 0;

async function enrolledUser() {
  const { id } = await createUser({
    name: "MFA Test",
    email: `mfa-${++n}@example.com`,
    password: "correct-horse-1",
  });
  const secret = encryptMfaSecret(RFC_KEY);
  await startMfaEnrollment(id, secret);
  const { codes, hashes } = generateRecoveryCodes();
  await enableMfa(id, secret, hashes);
  return { user: (await getUserById(id))!, codes };
}

const reload = async (id: string) => (await getUserById(id))!;

beforeAll(connectTestMongo);
afterAll(disconnectTestMongo);
// Only Date is faked; the Mongo driver needs real timers
beforeEach(() =>
  jest.useFakeTimers({
    now: 59 * 1000,
    doNotFake: [
      "nextTick",
      "setImmediate",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "queueMicrotask",
      "hrtime",
      "performance",
    ],
  }),
);
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("generateRecoveryCodes", () => {
  it("returns 10 distinct codes with matching SHA-256 hashes", () => {
    const { codes, hashes } = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    codes.forEach((c) =>
      expect(c).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/),
    );
    hashes.forEach((h) => expect(h).toMatch(/^[0-9a-f]{64}$/));
    expect(new Set(hashes).size).toBe(10);
  });
});

describe("assertMfaCode", () => {
  it("accepts an authenticator code and claims its time step", async () => {
    const { user } = await enrolledUser();
    await expect(assertMfaCode(user, "287082")).resolves.toBeUndefined();
    expect((await reload(user.id)).mfaLastUsedStep).toBe(1);
  });

  it("accepts an authenticator code pasted with a space", async () => {
    const { user } = await enrolledUser();
    await expect(assertMfaCode(user, " 287 082 ")).resolves.toBeUndefined();
  });

  it("rejects a reused code, and an older one from a login that read the user first", async () => {
    const { user } = await enrolledUser();
    // "359152" is the next step's code, which drift tolerance accepts
    await assertMfaCode(user, "359152");
    await expect(
      assertMfaCode(await reload(user.id), "359152"),
    ).rejects.toThrow("Invalid authentication code");
    await expect(assertMfaCode(user, "287082")).rejects.toThrow(
      "Invalid authentication code",
    );
    expect((await reload(user.id)).mfaLastUsedStep).toBe(2);
  });

  it("rejects a wrong code, and non-string input, without claiming a step", async () => {
    const { user } = await enrolledUser();
    await expect(assertMfaCode(user, "123456")).rejects.toThrow(
      "Invalid authentication code",
    );
    await expect(assertMfaCode(user, 287082)).rejects.toThrow(
      "Invalid authentication code",
    );
    expect((await reload(user.id)).mfaLastUsedStep).toBeUndefined();
  });

  it("spends each recovery code once, ignoring case and dashes", async () => {
    const { user, codes } = await enrolledUser();
    await expect(assertMfaCode(user, codes[0])).resolves.toBeUndefined();
    await expect(
      assertMfaCode(user, codes[0].replace(/-/g, "").toUpperCase()),
    ).rejects.toThrow("Invalid authentication code");
    expect((await reload(user.id)).mfaRecoveryCodes).toHaveLength(9);
  });

  it("rejects everything after 10 failures until the window passes", async () => {
    const { user } = await enrolledUser();
    for (let i = 0; i < 10; i++) {
      await expect(assertMfaCode(user, "000000")).rejects.toThrow(
        "Invalid authentication code",
      );
    }
    await expect(assertMfaCode(user, "287082")).rejects.toMatchObject({
      status: 429,
    });
    // Stored on the user, so every replica and restart sees the same count
    expect((await reload(user.id)).mfaAttempts).toBe(10);
    jest.setSystemTime(59 * 1000 + 15 * 60 * 1000);
    // A fresh window; any code for the new time is checked again, not blocked
    await expect(assertMfaCode(user, "000000")).rejects.toThrow(
      "Invalid authentication code",
    );
  });

  it("doesn't count successes or storage errors as failures", async () => {
    const { user, codes } = await enrolledUser();
    const updateOne = jest
      .spyOn(mongoose.Model, "updateOne")
      .mockRejectedValue(new Error("db down"));
    for (let i = 0; i < 12; i++) {
      await expect(assertMfaCode(user, "abcd-efgh")).rejects.toThrow("db down");
    }
    updateOne.mockRestore();
    for (const code of codes) {
      await expect(assertMfaCode(user, code)).resolves.toBeUndefined();
    }
    await expect(assertMfaCode(user, "000000")).rejects.toThrow(
      "Invalid authentication code",
    );
  });
});

describe("reencryptMfaSecret", () => {
  const hex = RFC_KEY.toString("hex");

  it("moves a secret from the old key to the current one", () => {
    const rotated = reencryptMfaSecret(
      AES.encrypt(hex, "old-key").toString(),
      "old-key",
    );
    expect(AES.decrypt(rotated, ENCRYPTION_KEY).toString(enc.Utf8)).toBe(hex);
  });

  it("leaves a secret already on the current key alone", () => {
    const current = encryptMfaSecret(RFC_KEY);
    expect(reencryptMfaSecret(current, "old-key")).toBe(current);
  });

  it("refuses a secret neither key can read", () => {
    const other = AES.encrypt(hex, "some-other-key").toString();
    expect(() => reencryptMfaSecret(other, "old-key")).toThrow(
      "Could not decrypt the MFA secret with either key",
    );
  });
});
