import mongoose from "mongoose";
import {
  getAuditHistory,
  insertAudit,
  revisionAuditDetails,
  scrubAuditDetails,
  sdkConnectionAuditDetails,
} from "back-end/src/models/AuditModel";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const revision = {
  id: "rev_1",
  organization: "org_1",
  authorId: "u_1",
  version: 3,
  status: "draft",
  title: "Add the VIP list",
  comment: "for launch",
  target: {
    type: "saved-group",
    id: "grp_1",
    snapshot: { values: ["secret@example.com"] },
    proposedChanges: [{ op: "replace", path: "/values", value: ["x"] }],
  },
  reviews: [{ comment: "looks good" }],
  activityLog: [{ proposedChangesSnapshot: [{ value: ["x"] }] }],
  dateCreated: "2026-11-01T00:00:00.000Z",
  dateUpdated: "2026-11-02T00:00:00.000Z",
};

const metadata = {
  id: "rev_1",
  organization: "org_1",
  authorId: "u_1",
  version: 3,
  status: "draft",
  target: { type: "saved-group", id: "grp_1" },
  dateCreated: "2026-11-01T00:00:00.000Z",
  dateUpdated: "2026-11-02T00:00:00.000Z",
};

describe("revision audit details", () => {
  it("keeps who, what and when, never contents", () => {
    expect(revisionAuditDetails(revision)).toEqual(metadata);
  });

  it("trims entries stored with full contents as they're read", () => {
    const stored = JSON.stringify({
      pre: revision,
      post: { ...revision, status: "merged" },
      context: { source: "api" },
    });
    expect(JSON.parse(scrubAuditDetails("revision", stored))).toEqual({
      pre: metadata,
      post: { ...metadata, status: "merged" },
      context: { source: "api" },
    });
  });

  it("leaves other entities' entries as stored", () => {
    const stored = JSON.stringify({ pre: { name: "a" }, post: { name: "b" } });
    expect(scrubAuditDetails("feature", stored)).toBe(stored);
  });

  it("drops details it can't parse", () => {
    expect(scrubAuditDetails("revision", "{not json")).toBe("");
  });
});

describe("SDK connection audit details", () => {
  it("keeps the connection's settings but not its keys", () => {
    const connection = {
      id: "sdk_1",
      key: "sdk-abc",
      encryptPayload: true,
      encryptionKey: "decrypt-me",
      proxy: { enabled: true, host: "https://p.example", signingKey: "sign" },
    };
    expect(sdkConnectionAuditDetails(connection)).toEqual({
      id: "sdk_1",
      key: "sdk-abc",
      encryptPayload: true,
      proxy: { enabled: true, host: "https://p.example" },
    });
    expect(sdkConnectionAuditDetails({ id: "sdk_2" })).toEqual({ id: "sdk_2" });
  });
});

describe("organization audit details", () => {
  const invite = { email: "new@example.com", role: "admin", key: "join-me" };
  const details = JSON.stringify({
    pre: { invites: [invite], licenseKey: "license_secret1111" },
    post: {
      invites: [{ ...invite, role: "analyst" }],
      licenseKey: "license_secret2222",
    },
    context: {},
  });
  const audits = () => mongoose.connection.db!.collection("audits");

  beforeAll(connectTestMongo);
  afterAll(disconnectTestMongo);

  it("never stores invite keys or the license key", async () => {
    await insertAudit(
      {
        organization: "org_write",
        user: { id: "u_1", email: "admin@example.com", name: "Admin" },
        event: "organization.update",
        entity: { object: "organization", id: "org_write" },
        details,
        dateCreated: new Date(),
      },
      "aud_write",
    );
    const stored = await audits().findOne({ id: "aud_write" });
    expect(JSON.parse(stored?.details)).toEqual({
      pre: {
        invites: [{ email: "new@example.com", role: "admin" }],
        licenseKey: "…1111",
      },
      post: {
        invites: [{ email: "new@example.com", role: "analyst" }],
        licenseKey: "…2222",
      },
      context: {},
    });
  });

  it("hides them in history entries stored before they were left out", async () => {
    await audits().insertOne({
      id: "aud_legacy",
      organization: "org_read",
      event: "organization.update",
      entity: { object: "organization", id: "org_read" },
      details,
      dateCreated: new Date(),
    });
    const { events } = await getAuditHistory(
      "org_read",
      "organization",
      undefined,
      50,
    );
    expect(events).toHaveLength(1);
    expect(events[0].details).toContain("new@example.com");
    expect(events[0].details).not.toContain("join-me");
    expect(events[0].details).not.toContain("license_secret");
  });

  it("keeps environment changes as lists", () => {
    const stored = JSON.stringify({
      pre: [{ id: "dev" }],
      post: [{ id: "dev" }, { id: "production" }],
    });
    expect(scrubAuditDetails("organization", stored)).toBe(stored);
  });

  it("reads back an entry scrubbed on write unchanged", () => {
    const once = scrubAuditDetails("organization", details);
    expect(scrubAuditDetails("organization", once)).toBe(once);
  });
});

describe("Vercel integration audit details", () => {
  it("leaves out the installation's access token", () => {
    const integration = {
      id: "vni_1",
      upsertData: {
        payload: {
          scopes: ["read"],
          credentials: { access_token: "vercel-token", token_type: "Bearer" },
        },
        authentication: { installation_id: "icfg_1" },
      },
    };
    const scrubbed = JSON.parse(
      scrubAuditDetails(
        "vercelNativeIntegration",
        JSON.stringify({ post: integration }),
      ),
    );
    expect(scrubbed.post).toEqual({
      id: "vni_1",
      upsertData: {
        payload: { scopes: ["read"] },
        authentication: { installation_id: "icfg_1" },
      },
    });
  });
});

describe("SSO connection audit details", () => {
  it("leaves out the client secret", () => {
    const stored = JSON.stringify({
      pre: { id: "sso_1", clientId: "client", clientSecret: "old" },
      post: { clientId: "client", clientSecret: "new" },
    });
    expect(JSON.parse(scrubAuditDetails("ssoConnection", stored))).toEqual({
      pre: { id: "sso_1", clientId: "client" },
      post: { clientId: "client" },
    });
  });
});

describe("Event Forwarder audit details", () => {
  it("leaves out the encrypted warehouse credentials", () => {
    const forwarder = {
      id: "efc_1",
      datasourceId: "ds_1",
      sinkType: "bigquery",
      config: "encrypted-credentials",
      status: "pending",
    };
    const stored = JSON.stringify({
      pre: forwarder,
      post: { ...forwarder, status: "ready" },
    });
    const kept = { id: "efc_1", datasourceId: "ds_1", sinkType: "bigquery" };
    expect(
      JSON.parse(scrubAuditDetails("eventForwarderConfig", stored)),
    ).toEqual({
      pre: { ...kept, status: "pending" },
      post: { ...kept, status: "ready" },
    });
  });
});
