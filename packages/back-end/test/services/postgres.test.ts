import {
  getNextVerifyServerCert,
  getPostgresSSLConfig,
} from "back-end/src/services/postgres";

describe("getPostgresSSLConfig", () => {
  it("disables TLS when ssl is off", () => {
    expect(getPostgresSSLConfig({ host: "db", ssl: false, caCert: "CA" })).toBe(
      false,
    );
    expect(getPostgresSSLConfig({ host: "db", ssl: "" })).toBe(false);
  });

  it("verifies the server certificate when a CA is provided", () => {
    expect(
      getPostgresSSLConfig({
        host: "10.0.0.1",
        ssl: "true",
        caCert: "CA",
        clientCert: "CERT",
        clientKey: "KEY",
      }),
    ).toEqual({
      rejectUnauthorized: true,
      host: "10.0.0.1",
      ca: "CA",
      cert: "CERT",
      key: "KEY",
    });
  });

  it("does not reject in lenient mode", () => {
    expect(
      getPostgresSSLConfig({ host: "db", ssl: true, caCert: "CA" }, true),
    ).toEqual({ rejectUnauthorized: false, host: "db", ca: "CA" });
  });

  it("encrypts without verifying when no CA is provided", () => {
    expect(getPostgresSSLConfig({ host: "db", ssl: true })).toEqual({
      rejectUnauthorized: false,
      host: "db",
    });
  });
});

describe("getNextVerifyServerCert", () => {
  const withCa = { ssl: "true", caCert: "CA" };

  it("only applies to the Postgres family", () => {
    expect(getNextVerifyServerCert("mysql", {}, withCa, null)).toBeUndefined();
    expect(getNextVerifyServerCert("redshift", {}, withCa, null)).toBe(true);
    expect(getNextVerifyServerCert("vertica", {}, withCa, null)).toBe(true);
  });

  it("enforces a new or replaced CA", () => {
    expect(getNextVerifyServerCert("postgres", {}, withCa, null)).toBe(true);
    expect(
      getNextVerifyServerCert("postgres", { caCert: "OLD" }, withCa, false),
    ).toBe(true);
  });

  it("clears the setting when no CA is in use", () => {
    expect(
      getNextVerifyServerCert("postgres", withCa, { ssl: "true" }, false),
    ).toBeNull();
    expect(
      getNextVerifyServerCert("postgres", withCa, { caCert: "CA" }, true),
    ).toBeNull();
  });

  it("keeps enforcing, and re-checks a failing source, on other edits", () => {
    expect(getNextVerifyServerCert("postgres", withCa, withCa, true)).toBe(
      true,
    );
    expect(
      getNextVerifyServerCert("postgres", withCa, withCa, false),
    ).toBeNull();
    expect(
      getNextVerifyServerCert("postgres", withCa, withCa, undefined),
    ).toBeNull();
  });
});
