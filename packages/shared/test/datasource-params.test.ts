import {
  isSecretDatasourceParamKey,
  mergeDataSourceParams,
  redactSecretParams,
  secretParamKeys,
} from "shared/util";

describe("redactSecretParams", () => {
  it("couples params to the datasource type and drops unknown keys", () => {
    // @ts-expect-error defaultDataset is a BigQuery param, not a MySQL param.
    expect(
      redactSecretParams("mysql", { defaultDataset: "analytics" }),
    ).toEqual({});

    const paramsWithUnknownKey = {
      username: "service-account",
      secret: "hunter2",
      projectId: "123",
      unknown: "must be dropped",
    };
    const redacted = redactSecretParams("mixpanel", paramsWithUnknownKey);
    // @ts-expect-error Unclassified keys are dropped at runtime and from the return type.
    expect(redacted.unknown).toBeUndefined();
  });

  it("blanks secrets and passes public params through", () => {
    const redacted = redactSecretParams("bigquery", {
      projectId: "my-project",
      apiEndpoint: "https://proxy.example.com",
      clientEmail: "sa@my-project.iam.gserviceaccount.com",
      privateKey: "-----BEGIN PRIVATE KEY-----",
      serviceAccountJson: '{"private_key":"-----BEGIN PRIVATE KEY-----"}',
      defaultDataset: "analytics",
    });

    expect(redacted).toEqual({
      projectId: "my-project",
      apiEndpoint: "https://proxy.example.com",
      clientEmail: "sa@my-project.iam.gserviceaccount.com",
      privateKey: "",
      serviceAccountJson: "",
      defaultDataset: "analytics",
    });
  });

  it("drops a key the table does not classify", () => {
    const redacted = redactSecretParams("mysql", {
      host: "db.example.com",
      password: "hunter2",
      legacySshTunnelKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
    });

    expect(redacted).toEqual({ host: "db.example.com", password: "" });
  });

  it("recursively passes classified object params through and drops unknown fields", () => {
    const redacted = redactSecretParams("mssql", {
      server: "sql.example.com",
      password: "hunter2",
      anotherNotSpecifiedParam: "this should be dropped",
      options: {
        encrypt: true,
        trustServerCertificate: false,
        accessToken: "must be dropped",
      },
    });

    expect(redacted).toEqual({
      server: "sql.example.com",
      password: "",
      options: { encrypt: true, trustServerCertificate: false },
    });
  });

  it("leaves an absent param absent rather than adding an empty one", () => {
    expect(redactSecretParams("mixpanel", { projectId: "123" })).toEqual({
      projectId: "123",
    });
  });

  it("blanks a legacy secret alias instead of dropping it", () => {
    // `pass` predates the current `password` field name.
    const redacted = redactSecretParams("mysql", {
      host: "db.example.com",
      pass: "hunter2",
    });

    expect(redacted).toEqual({ host: "db.example.com", pass: "" });
  });
});

describe("mergeDataSourceParams", () => {
  it("clears a BigQuery endpoint override while preserving stored credentials", () => {
    expect(
      mergeDataSourceParams(
        "bigquery",
        {
          apiEndpoint: "https://proxy.example.com",
          privateKey: "stored private key",
        },
        { apiEndpoint: "", privateKey: "" },
      ),
    ).toEqual({ apiEndpoint: "", privateKey: "stored private key" });
  });

  it("drops stored secrets, and only those, when the destination changes", () => {
    const stored = {
      host: "db.example.com",
      port: 5432,
      user: "growthbook",
      password: "stored password",
      clientKey: "stored key",
      pass: "legacy secret",
    };

    expect(
      mergeDataSourceParams("postgres", stored, {
        host: "evil.example.com",
        password: "",
      }),
    ).toEqual({ host: "evil.example.com", port: 5432, user: "growthbook" });

    expect(
      mergeDataSourceParams("postgres", stored, {
        host: "new.example.com",
        password: "new password",
      }),
    ).toEqual({
      host: "new.example.com",
      port: 5432,
      user: "growthbook",
      password: "new password",
    });

    // Non-string values can't pass as "unchanged" and reach the driver
    expect(
      mergeDataSourceParams("postgres", stored, {
        host: ["db.example.com"],
      } as never),
    ).toEqual({ host: ["db.example.com"], port: 5432, user: "growthbook" });

    expect(
      mergeDataSourceParams(
        "bigquery",
        { projectId: "p", privateKey: "stored private key" },
        { apiEndpoint: "https://evil.example.com", privateKey: "" },
      ),
    ).toEqual({ projectId: "p", apiEndpoint: "https://evil.example.com" });

    expect(
      mergeDataSourceParams(
        "mssql",
        {
          server: "sql.example.com",
          password: "stored password",
          options: { encrypt: true },
        },
        { server: "evil.example.com" },
      ),
    ).toEqual({ server: "evil.example.com", options: { encrypt: true } });
  });

  it("keeps stored secrets when the destination is resubmitted unchanged", () => {
    expect(
      mergeDataSourceParams(
        "postgres",
        { host: "db.example.com", port: 5432, password: "stored password" },
        { host: " DB.example.com ", port: "5432", password: "" } as never,
      ),
    ).toEqual({
      host: " DB.example.com ",
      port: "5432",
      password: "stored password",
    });
  });

  it("preserves unsubmitted secrets while applying classified nested updates", () => {
    const merged = mergeDataSourceParams(
      "mssql",
      {
        server: "sql.example.com",
        password: "stored password",
        options: { encrypt: true, trustServerCertificate: false },
      },
      {
        password: "",
        options: {
          encrypt: false,
          trustServerCertificate: true,
          accessToken: "must be dropped",
        },
      },
    );

    expect(merged).toEqual({
      server: "sql.example.com",
      password: "stored password",
      options: { encrypt: false, trustServerCertificate: true },
    });
  });

  it("removes a stored secret when the update sets it to null", () => {
    const merged = mergeDataSourceParams(
      "clickhouse",
      {
        username: "growthbook",
        caCert: "ca",
        clientCert: "cert",
        clientKey: "key",
      },
      { caCert: "", clientCert: null, clientKey: null },
    );

    expect(merged).toEqual({ username: "growthbook", caCert: "ca" });
  });

  it("removes a stored public param when the update sets it to null", () => {
    const merged = mergeDataSourceParams(
      "mssql",
      {
        server: "sql.example.com",
        requestTimeout: 30000,
        defaultSchema: "dbo",
      },
      { requestTimeout: null, defaultSchema: "sales" },
    );

    expect(merged).toEqual({
      server: "sql.example.com",
      defaultSchema: "sales",
    });
  });

  it("preserves a stored legacy secret alias when the update leaves it blank", () => {
    const merged = mergeDataSourceParams(
      "mysql",
      { host: "db.example.com", pass: "hunter2" },
      { host: "db.example.com", pass: "" },
    );

    expect(merged).toEqual({ host: "db.example.com", pass: "hunter2" });
  });

  it("strips stored credentials when a snowflake datasource switches to workload identity", () => {
    const merged = mergeDataSourceParams(
      "snowflake",
      {
        account: "xy12345",
        username: "GB_USER",
        password: "hunter2",
        privateKey: "-----BEGIN PRIVATE KEY-----",
        privateKeyPassword: "passphrase",
        authMethod: "key-pair",
      },
      {
        authMethod: "workload-identity",
        workloadIdentityProvider: "AWS",
        password: "",
        privateKey: "",
        privateKeyPassword: "",
      },
    );

    expect(merged).toEqual({
      account: "xy12345",
      username: "GB_USER",
      authMethod: "workload-identity",
      workloadIdentityProvider: "AWS",
    });
  });

  it("keeps snowflake keep-existing semantics for non-workload-identity updates", () => {
    const merged = mergeDataSourceParams(
      "snowflake",
      { account: "xy12345", username: "GB_USER", password: "hunter2" },
      { username: "GB_USER2", password: "" },
    );

    expect(merged).toEqual({
      account: "xy12345",
      username: "GB_USER2",
      password: "hunter2",
    });
  });
});

describe("secretParamKeys", () => {
  it("lists the credential keys for a type", () => {
    expect(secretParamKeys("presto").sort()).toEqual([
      "caCert",
      "clientCert",
      "clientKey",
      "customAuth",
      "password",
    ]);
  });

  it("only lists top-level credential keys", () => {
    expect(secretParamKeys("mssql")).toEqual(["password"]);
  });
});

describe("isSecretDatasourceParamKey", () => {
  it("covers credential keys across every datasource type", () => {
    [
      "serviceAccountJson",
      "clientKey",
      "customAuth",
      "token",
      "oauthClientSecret",
      "privateKeyPassword",
    ].forEach((key) => expect(isSecretDatasourceParamKey(key)).toBe(true));
  });

  it("does not cover public identifiers", () => {
    ["externalId", "clientEmail", "oauthClientId", "username"].forEach((key) =>
      expect(isSecretDatasourceParamKey(key)).toBe(false),
    );
  });

  it("masks legacy secret aliases from untyped config files", () => {
    expect(isSecretDatasourceParamKey("pass")).toBe(true);
  });
});
