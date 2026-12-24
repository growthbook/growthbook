import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ApiKeyInterface } from "shared/types/apikey";
import { OrganizationInterface } from "shared/types/organization";
import { hashToken } from "back-end/src/util/oauth-token.util";
import { ReqContextClass } from "back-end/src/services/context";
import { waitForIndexes } from "back-end/src/models/BaseModel";
import { COLLECTION_NAME as API_KEY_COLLECTION } from "back-end/src/models/ApiKeyModel";
import { getCollection } from "back-end/src/util/mongo.util";
import {
  apiKeyLookupValues,
  dangerousLookupOrganizationByApiKey,
  hashedApiKey,
  isApiKeyForUserInOrganization,
  migrateApiKey,
  roleForApiKey,
  resolveRequestedBy,
  resolveRequestedByFor,
  apiKeyEventUser,
} from "back-end/src/util/api-key.util";
import {
  encodeArmingApiKeyId,
  decodeArmingApiKeyId,
  armerActor,
} from "back-end/src/util/armingApiKeyId";

describe("api key utils", () => {
  describe("isApiKeyForUserInOrganization", () => {
    it("should return true when a user is in an org", () => {
      const apiKey: Partial<ApiKeyInterface> = {
        userId: "user-abc123",
      };
      const org: Partial<OrganizationInterface> = {
        members: [
          {
            environments: [],
            id: "user-abc123",
            role: "admin",
            limitAccessByEnvironment: true,
          },
        ],
      };

      const result = isApiKeyForUserInOrganization(apiKey, org);

      expect(result).toEqual(true);
    });

    it("should return false when a user is not in an org", () => {
      const apiKey: Partial<ApiKeyInterface> = {
        userId: "user-xyz789",
      };
      const org: Partial<OrganizationInterface> = {
        members: [
          {
            environments: [],
            id: "user-abc123",
            role: "admin",
            limitAccessByEnvironment: true,
          },
          {
            environments: [],
            id: "user-def456",
            role: "readonly",
            limitAccessByEnvironment: true,
          },
        ],
      };

      const result = isApiKeyForUserInOrganization(apiKey, org);

      expect(result).toEqual(false);
    });

    it("should return false when an invalid API key is provided", () => {
      const apiKey: Partial<ApiKeyInterface> = {
        id: "key_712578938",
      };
      const org: Partial<OrganizationInterface> = {
        members: [
          {
            environments: [],
            id: "user-abc123",
            role: "admin",
            limitAccessByEnvironment: true,
          },
          {
            environments: [],
            id: "user-def456",
            role: "readonly",
            limitAccessByEnvironment: true,
          },
        ],
      };

      const result = isApiKeyForUserInOrganization(apiKey, org);

      expect(result).toEqual(false);
    });

    it("should return false when an invalid organization is provided", () => {
      const apiKey: Partial<ApiKeyInterface> = {
        userId: "user-abc123",
      };
      const org: Partial<OrganizationInterface> = {};

      const result = isApiKeyForUserInOrganization(apiKey, org);

      expect(result).toEqual(false);
    });
  });

  describe("roleForApiKey", () => {
    it("should return admin for secret keys without roles", () => {
      const input: Pick<ApiKeyInterface, "role" | "userId" | "secret"> = {
        role: undefined,
        userId: undefined,
        secret: true,
      };

      expect(roleForApiKey(input)).toEqual("admin");
    });

    it("should return null for non-secret keys", () => {
      const input: Pick<ApiKeyInterface, "role" | "userId" | "secret"> = {
        role: undefined,
        userId: undefined,
        secret: false,
      };

      expect(roleForApiKey(input)).toEqual(null);
    });

    it("should return null for secret keys with user IDs", () => {
      const input: Pick<ApiKeyInterface, "role" | "userId" | "secret"> = {
        role: undefined,
        userId: "user-abc123",
        secret: true,
      };

      expect(roleForApiKey(input)).toEqual(null);
    });

    it("should return readonly for secret keys with readonly specified", () => {
      const input: Pick<ApiKeyInterface, "role" | "userId" | "secret"> = {
        role: "readonly",
        userId: undefined,
        secret: true,
      };

      expect(roleForApiKey(input)).toEqual("readonly");
    });
  });

  describe("migrateApiKey", () => {
    it("should strip the role from every user-attributed key", () => {
      for (const role of ["user", "visualEditor"]) {
        const migrated = migrateApiKey({
          userId: "user-abc123",
          role,
          secret: true,
          dateCreated: new Date(),
        });

        expect(migrated.role).toBeUndefined();
      }
    });

    it("should keep the cap role on a scoped PAT", () => {
      const migrated = migrateApiKey({
        userId: "user-abc123",
        role: "readonly",
        scoped: true,
        secret: true,
        dateCreated: new Date(),
      });

      expect(migrated.role).toEqual("readonly");
    });

    it("should let a key saved as rejecting Requested-By accept it", () => {
      const migrated = migrateApiKey({
        role: "admin",
        secret: true,
        requesterHeader: "rejected",
        dateCreated: new Date(),
      });

      expect(migrated.actAs).toBeUndefined();
      expect(migrated).not.toHaveProperty("requesterHeader");
    });

    it("should make a key saved as requiring Requested-By a User key", () => {
      const migrated = migrateApiKey({
        role: "admin",
        secret: true,
        requesterHeader: "required",
        requesterPermissions: "key",
        dateCreated: new Date(),
      });

      expect(migrated.actAs).toEqual("user");
      expect(migrated).not.toHaveProperty("requesterHeader");
      expect(migrated).not.toHaveProperty("requesterPermissions");
    });

    it("should still default a roleless org secret key to admin", () => {
      const migrated = migrateApiKey({
        role: undefined,
        secret: true,
        dateCreated: new Date(),
      });

      expect(migrated.role).toEqual("admin");
    });
  });

  describe("apiKeyLookupValues", () => {
    it("matches a secret by its hash, or as-is for SDK keys and unhashed secrets", () => {
      const secret = "secret_admin_abc123";
      expect(apiKeyLookupValues(secret)).toEqual([hashToken(secret), secret]);
    });

    it("never matches a presented hash as-is, so a leaked hash isn't a credential", () => {
      const storedHash = hashToken("secret_admin_abc123");
      expect(apiKeyLookupValues(storedHash)).toEqual([hashToken(storedHash)]);
    });
  });

  describe("hashedApiKey", () => {
    it("hashes a legacy plaintext key", () => {
      expect(hashedApiKey("secret_admin_abc123")).toEqual(
        hashToken("secret_admin_abc123"),
      );
    });

    it("leaves an already hashed key alone", () => {
      const storedHash = hashToken("secret_admin_abc123");
      expect(hashedApiKey(storedHash)).toEqual(storedHash);
    });
  });
});

describe("secret keys stored as hashes", () => {
  let mongo: MongoMemoryServer;
  const apiKeys = () =>
    new ReqContextClass({
      org: {
        id: "org_hash",
        name: "Org",
        ownerEmail: "admin@example.com",
        url: "",
        dateCreated: new Date(),
        members: [{ id: "u_admin", role: "admin" }],
      },
      user: { id: "u_admin", email: "admin@example.com" },
      auditUser: { id: "u_admin", email: "admin@example.com", name: "Admin" },
    }).models.apiKeys;
  const stored = (id: string) =>
    getCollection<ApiKeyInterface>(API_KEY_COLLECTION).findOne({ id });

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  }, 30000);
  afterAll(async () => {
    await waitForIndexes();
    await mongoose.disconnect();
    await mongo?.stop();
  });
  beforeEach(async () => {
    await getCollection(API_KEY_COLLECTION).deleteMany({});
  });

  it("stores only the hash, and authenticates the secret but not the hash", async () => {
    const { apiKey, plaintextKey } = await apiKeys().createOrganizationApiKey({
      description: "ci",
      roleId: "admin",
    });
    const doc = await stored(apiKey.id as string);
    expect(doc?.key).toEqual(hashToken(plaintextKey));
    expect(JSON.stringify(doc)).not.toContain(plaintextKey);

    expect(
      (await dangerousLookupOrganizationByApiKey(plaintextKey)).id,
    ).toEqual(apiKey.id);
    await expect(
      dangerousLookupOrganizationByApiKey(doc?.key as string),
    ).rejects.toThrow("Invalid API key");
  });

  it("keeps a legacy plaintext key working, and hashes it when rotated", async () => {
    const legacy = "secret_admin_legacyplaintext123";
    await getCollection(API_KEY_COLLECTION).insertOne({
      id: "key_legacy",
      organization: "org_hash",
      key: legacy,
      secret: true,
      role: "admin",
      environment: "",
      project: "",
      encryptSDK: false,
      description: "legacy",
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });
    expect((await dangerousLookupOrganizationByApiKey(legacy)).id).toEqual(
      "key_legacy",
    );

    const { plaintextKey } = await apiKeys().rotateSecret("key_legacy", 24);
    const doc = await stored("key_legacy");
    expect(doc?.key).toEqual(hashToken(plaintextKey));
    expect(doc?.previousKey).toEqual(hashToken(legacy));

    for (const secret of [plaintextKey, legacy]) {
      expect((await dangerousLookupOrganizationByApiKey(secret)).id).toEqual(
        "key_legacy",
      );
    }
    for (const hash of [doc?.key, doc?.previousKey]) {
      await expect(
        dangerousLookupOrganizationByApiKey(hash as string),
      ).rejects.toThrow("Invalid API key");
    }
  });

  it("issues a working visual editor secret however often it's opened", async () => {
    const secrets: string[] = [];
    for (let i = 0; i < 3; i++) {
      secrets.push(await apiKeys().issueVisualEditorApiKey("u_admin"));
    }
    const [current, previous] = await Promise.all(
      [secrets[2], secrets[1]].map(dangerousLookupOrganizationByApiKey),
    );
    expect(current.id).toBeTruthy();
    expect(previous.id).toEqual(current.id);
  });
});

const org = {
  members: [{ id: "u_alice" }, { id: "u_bob" }, { id: "u_carol" }],
} as unknown as OrganizationInterface;

describe("resolveRequestedBy", () => {
  const users = [
    { id: "u_alice", name: "Alice", email: "alice@example.com" },
    { id: "u_bob", name: "", email: "bob@example.com" },
    { id: "u_outsider", name: "Out", email: "out@example.com" },
    {
      id: "u_carol",
      name: "Carol",
      email: "carol@example.com",
      suspended: true,
    },
  ];
  const lookup = {
    byId: async (id: string) => users.find((u) => u.id === id) ?? null,
    byEmail: async (email: string) =>
      users.find((u) => u.email === email) ?? null,
  };

  it("returns null when the header is absent or blank", async () => {
    expect(await resolveRequestedBy(undefined, org, lookup)).toBeNull();
    expect(await resolveRequestedBy("  ", org, lookup)).toBeNull();
  });

  it("matches a member by user id or email", async () => {
    expect(await resolveRequestedBy("u_alice", org, lookup)).toEqual({
      id: "u_alice",
      name: "Alice",
      email: "alice@example.com",
    });
    expect(await resolveRequestedBy("bob@example.com", org, lookup)).toEqual({
      id: "u_bob",
      name: "",
      email: "bob@example.com",
    });
  });

  it("refuses a user who is not a member with a 400", async () => {
    await expect(
      resolveRequestedBy("out@example.com", org, lookup),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("refuses a suspended member by id or email with a 400", async () => {
    for (const named of ["u_carol", "carol@example.com"]) {
      await expect(
        resolveRequestedBy(named, org, lookup),
      ).rejects.toMatchObject({ status: 400, message: /suspended/ });
    }
  });

  it("lets a token through without the header", async () => {
    await expect(
      resolveRequestedByFor(undefined, null, org, lookup),
    ).resolves.toBeNull();
  });
});

describe("arming API key ids", () => {
  it("leaves a key without a requester as its bare id", () => {
    expect(encodeArmingApiKeyId("key_abc", undefined)).toBe("key_abc");
    expect(decodeArmingApiKeyId("key_abc")).toEqual({
      apiKeyId: "key_abc",
      requesterId: null,
      oauth: null,
    });
  });

  it("round-trips the requester alongside the key", () => {
    const id = encodeArmingApiKeyId("key_abc", "u_123");
    expect(id).toBe("key_abc:u_123");
    expect(decodeArmingApiKeyId(id)).toEqual({
      apiKeyId: "key_abc",
      requesterId: "u_123",
      oauth: null,
    });
  });

  it("round-trips an OAuth sign-in, whatever its client id holds", () => {
    const oauth = {
      clientId: "https://agent.example/c:1@x",
      userId: "u_123",
      armedAt: 1767225600000,
    };
    expect(
      decodeArmingApiKeyId(encodeArmingApiKeyId("key_abc", undefined, oauth)),
    ).toEqual({ apiKeyId: "key_abc", requesterId: null, oauth });
  });
});

describe("apiKeyEventUser", () => {
  const dana = { id: "u_dana", name: "Dana", email: "dana@example.com" };
  const key = { description: "CI key" };

  it.each([
    ["acts as them, as a User key", { ...key, actAs: "user" as const }, true],
    ["keeps its own role, as a System key", key, false],
  ])("records an org key naming a member that %s", (_, apiKey, assumed) => {
    expect(
      apiKeyEventUser({
        apiKeyId: "key_ci",
        key: apiKey,
        owner: null,
        requester: dana,
      }),
    ).toEqual({
      type: "api_key",
      apiKey: "key_ci",
      name: "CI key",
      requestedBy: dana,
      ...(assumed ? { assumedRole: true } : {}),
    });
  });

  it("records an org key that names no one under its own name", () => {
    expect(
      apiKeyEventUser({
        apiKeyId: "key_ci",
        key,
        owner: null,
        requester: null,
      }),
    ).toEqual({ type: "api_key", apiKey: "key_ci", name: "CI key" });
  });

  it("records a personal access token as its owner", () => {
    expect(
      apiKeyEventUser({
        apiKeyId: "key_pat",
        key,
        owner: dana,
        requester: null,
      }),
    ).toEqual({ type: "api_key", apiKey: "key_pat", ...dana });
  });
});

describe("armerActor", () => {
  const member = { id: "u_dana", name: "Dana", email: "dana@example.com" };
  const assumed = {
    type: "api_key" as const,
    apiKey: "key_1",
    name: "Bot",
    requestedBy: member,
    assumedRole: true,
  };
  const itself = {
    type: "api_key" as const,
    apiKey: "key_1",
    name: "Bot",
    requestedBy: member,
  };

  it.each([
    [
      "the key assuming the member it armed for",
      { activityLog: [{ user: itself }, { user: assumed }] },
      "key_1:u_dana",
      assumed,
    ],
    [
      "the key acting as itself",
      { activityLog: [{ user: assumed }, { user: itself }] },
      "key_1",
      itself,
    ],
    [
      "a key that left no actor by its ID",
      {},
      "key_1:u_dana",
      {
        type: "api_key",
        apiKey: "key_1",
        requestedBy: { id: "u_dana", name: "", email: "" },
        assumedRole: true,
      },
    ],
    [
      "a member",
      { createdBy: { type: "dashboard" as const, ...member } },
      "u_dana",
      { type: "dashboard", ...member },
    ],
  ])("finds %s", (_label, revision, armerId, expected) => {
    expect(armerActor(revision, armerId)).toEqual(expected);
  });
});
