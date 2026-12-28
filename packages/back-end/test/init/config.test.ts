import { getConfigDatasources } from "back-end/src/init/config";

// Serves config.yml from memory; every other path reads the real file system.
// The YAML lives in the factory because config.ts reads it on import.
jest.mock("fs", () => {
  const actual = jest.requireActual<typeof import("fs")>("fs");
  const yaml = `
datasources:
  strict:
    type: postgres
    name: Strict
    verifyServerCert: true
    params: { host: db, ssl: true, caCert: CA }
    settings:
      queries:
        exposure:
          - id: users
            name: Users
            userIdType: user_id
            query: SELECT 1
            dimensions: [country]
  unset:
    type: postgres
    name: Unset
    params: { host: db, ssl: true, caCert: CA }
`;
  const isConfig = (p: unknown) => String(p).endsWith("config/config.yml");
  return {
    ...actual,
    existsSync: (p: string) => isConfig(p) || actual.existsSync(p),
    statSync: (p: string) =>
      isConfig(p) ? { mtimeMs: 1 } : actual.statSync(p),
    readFileSync: (p: string, encoding: BufferEncoding) =>
      isConfig(p) ? yaml : actual.readFileSync(p, encoding),
  };
});

describe("getConfigDatasources", () => {
  it("keeps verifyServerCert, since a file-config source can't record it", () => {
    const byId = Object.fromEntries(
      getConfigDatasources("org").map((d) => [d.id, d]),
    );
    expect(byId.strict.verifyServerCert).toBe(true);
    expect(byId.unset.verifyServerCert).toBeUndefined();
  });

  it("derives dimension settings on every read without confirming them", () => {
    const read = () =>
      getConfigDatasources("org").find((d) => d.id === "strict")!.settings;
    expect(read().exposureDimensionSettings).toBeDefined();
    expect(read().exposureDimensionSettingsConfirmed).toBeUndefined();
  });
});
