import request from "supertest";
import mongoose from "mongoose";
import type { QueryResponse } from "shared/types/integrations";
import type { SDKConnectionInterface } from "shared/types/sdk-connection";
import { encryptParams } from "back-end/src/services/datasource";
import { getAuthConnection } from "back-end/src/services/auth";
import ClickHouse from "back-end/src/integrations/ClickHouse";

// One middleware instance for the whole process. app.ts captures it at load,
// and the test switches which member that session belongs to.
jest.mock("back-end/src/services/auth", () => {
  const actual = jest.requireActual<
    typeof import("back-end/src/services/auth")
  >("back-end/src/services/auth");
  const session = { email: "viewer@example.com" };
  const middleware = Object.assign(
    jest.fn((req, _res, next) => {
      req.user = {
        email: session.email,
        email_verified: true,
        name: "Member",
      };
      next();
    }),
    { session },
  );
  return {
    ...actual,
    getAuthConnection: () => ({ middleware }),
  };
});
import { findSDKConnectionsByOrganization } from "back-end/src/models/SdkConnectionModel";
import { getSessionReplayEventsByStoragePrefix } from "back-end/src/services/session-replay";
import type { SessionReplayRow } from "back-end/src/services/clickhouse";
import { setupApp } from "./api.setup";

jest.mock("back-end/src/models/SdkConnectionModel", () => {
  const actual = jest.requireActual<
    typeof import("back-end/src/models/SdkConnectionModel")
  >("back-end/src/models/SdkConnectionModel");
  const findSDKConnectionsByOrganization = Object.assign(
    jest.fn(
      async (
        context: Parameters<typeof actual.findSDKConnectionsByOrganization>[0],
      ) => {
        const found = await actual.findSDKConnectionsByOrganization(context);
        const control = findSDKConnectionsByOrganization.mockControl;
        control.calls += 1;
        if (control.includeLate && control.calls >= 2 && found[0]) {
          return [
            ...found,
            {
              ...found[0],
              id: "sdk_late",
              key: LATE_CLIENT_KEY,
              projects: [DENIED_PROJECT],
            },
          ];
        }
        return found;
      },
    ),
    { mockControl: { includeLate: false, calls: 0 } },
  );
  return { ...actual, findSDKConnectionsByOrganization };
});

jest.mock("back-end/src/services/session-replay", () => {
  const actual = jest.requireActual<
    typeof import("back-end/src/services/session-replay")
  >("back-end/src/services/session-replay");
  return {
    ...actual,
    getSessionReplayEventsByStoragePrefix: jest.fn(async () => [
      {
        type: 4,
        timestamp: 1,
        data: { href: "https://shop.example/recorded" },
      },
    ]),
  };
});

const ORG_ID = "org_replay_authz";
const DENIED_PROJECT = "proj_denied";
const LATE_CLIENT_KEY = "sdk-late";
const LATE_SESSION_ID = "sess_late";

const READER = { id: "u_reader", email: "reader@example.com" };
const SCOPED = { id: "u_scoped", email: "scoped@example.com" };
const SPLIT = { id: "u_split", email: "split@example.com" };
const VIEWER = { id: "u_viewer", email: "viewer@example.com" };

type ListedSession = {
  id: string;
  userId: string;
  attributes: Record<string, string>;
  urlsVisited: string[];
  urlFirst: string;
  pageTitle: string;
  userAgent: string;
  country: string;
};

type LookupControl = { includeLate: boolean; calls: number };

function lookupControl(): LookupControl {
  return (
    findSDKConnectionsByOrganization as typeof findSDKConnectionsByOrganization & {
      mockControl: LookupControl;
    }
  ).mockControl;
}

const eventsMock = jest.mocked(getSessionReplayEventsByStoragePrefix);

function connection(
  id: string,
  key: string,
  projects: string[],
): SDKConnectionInterface {
  return {
    id,
    name: id,
    organization: ORG_ID,
    dateCreated: new Date("2026-04-01T00:00:00.000Z"),
    dateUpdated: new Date("2026-04-01T00:00:00.000Z"),
    languages: ["javascript"],
    environment: "production",
    projects,
    encryptPayload: false,
    encryptionKey: "",
    key,
    connected: false,
    proxy: {
      enabled: false,
      host: "",
      signingKey: "",
      connected: false,
      version: "",
      error: "",
      lastError: null,
    },
  };
}

function row(input: {
  id: string;
  key: string;
  userId: string;
  url: string;
  title: string;
  country: string;
  started: string;
}): SessionReplayRow {
  return {
    session_replay_id: input.id,
    organization: ORG_ID,
    client_key: input.key,
    user_id: input.userId,
    device_id: `device-${input.id}`,
    s3_key: `${ORG_ID}/${input.id}/0.json.gz`,
    started_at: input.started,
    ended_at: input.started,
    last_event_at: input.started,
    created_at: input.started,
    duration_ms: 5000,
    event_count: 4,
    error_count: 0,
    url_first: input.url,
    urls_visited: [input.url, `${input.url}/next`],
    page_title: input.title,
    viewport_width: 1280,
    viewport_height: 720,
    attributes: { email: `${input.userId}@shop.example` },
    feature_keys: ["flag_checkout"],
    experiment_keys: ["exp_checkout"],
    country: input.country,
    user_agent: `Mozilla/5.0 (${input.userId})`,
    device: "desktop",
    browser: "Chrome",
  };
}

// Same rows the managed-warehouse query would return for this org. The query
// itself does not apply view-session-replay; it only applies the filters
// listSessionReplays writes into SQL.
const FIXTURES: SessionReplayRow[] = [
  row({
    id: "sess_a",
    key: "sdk-a",
    userId: "end-user-a",
    url: "https://shop.example/account/a",
    title: "Account A",
    country: "US",
    started: "2026-04-29 17:42:11.000",
  }),
  row({
    id: "sess_b",
    key: "sdk-b",
    userId: "end-user-b",
    url: "https://shop.example/account/b",
    title: "Account B",
    country: "DE",
    started: "2026-04-29 17:43:11.000",
  }),
  row({
    id: "sess_both",
    key: "sdk-both",
    userId: "end-user-both",
    url: "https://shop.example/account/both",
    title: "Account Both",
    country: "FR",
    started: "2026-04-29 17:44:11.000",
  }),
  row({
    id: "sess_all",
    key: "sdk-all",
    userId: "end-user-all",
    url: "https://shop.example/account/all",
    title: "Account All",
    country: "JP",
    started: "2026-04-29 17:45:11.000",
  }),
  row({
    id: LATE_SESSION_ID,
    key: LATE_CLIENT_KEY,
    userId: "end-user-late",
    url: "https://shop.example/account/late",
    title: "Account Late",
    country: "CA",
    started: "2026-04-29 17:46:11.000",
  }),
];

const PRIVATE_MARKERS = FIXTURES.flatMap((fixture) => [
  fixture.user_id,
  fixture.url_first,
  fixture.page_title,
  fixture.user_agent,
  fixture.country,
  fixture.attributes.email,
  ...fixture.urls_visited,
]);

function unescapedLiteral(value: string): string {
  return value.replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

function sqlStringEquals(sql: string, expression: string): string | null {
  const match = new RegExp(`${expression} '((?:\\\\'|[^'])*)'`).exec(sql);
  return match ? unescapedLiteral(match[1]) : null;
}

function sqlColumnEquals(sql: string, column: string): string | null {
  return sqlStringEquals(sql, `${column} =`);
}

function sqlStringIn(sql: string, column: string): string[] | null {
  const marker = `${column} IN (`;
  const start = sql.indexOf(marker);
  if (start < 0) return null;
  const end = sql.indexOf(")", start);
  if (end < 0) return null;
  return [
    ...sql.slice(start + marker.length, end).matchAll(/'((?:\\'|[^'])*)'/g),
  ].map((match) => unescapedLiteral(match[1]));
}

function sqlNumberCompare(
  sql: string,
  expression: string,
  operator: ">=" | "<=",
): number | null {
  const match = new RegExp(`${expression} ${operator} (\\d+)`).exec(sql);
  return match ? Number(match[1]) : null;
}

/**
 * Applies the filters `listSessionReplays` and
 * `getSessionReplayChunksBySessionId` write. It does not grant or deny by
 * permission: a client key that reaches the SQL comes back.
 */
function rowsMatchingSessionReplaySql(sql: string): SessionReplayRow[] {
  if (sql.includes("FROM session_replay_metadata")) {
    const sessionId = sqlColumnEquals(sql, "session_replay_id");
    return FIXTURES.filter(
      (fixture) =>
        sessionId !== null && fixture.session_replay_id === sessionId,
    );
  }

  if (!sql.includes("FROM session_replay_sessions")) {
    throw new Error(`Unexpected session replay query: ${sql}`);
  }

  let rows = FIXTURES.slice();
  const clientKeys = sqlStringIn(sql, "client_key");
  if (clientKeys) {
    rows = rows.filter((fixture) => clientKeys.includes(fixture.client_key));
  }
  const clientKey = sqlColumnEquals(sql, "client_key");
  if (clientKey !== null) {
    rows = rows.filter((fixture) => fixture.client_key === clientKey);
  }
  const userId = sqlColumnEquals(sql, "user_id");
  if (userId !== null) {
    rows = rows.filter((fixture) => fixture.user_id === userId);
  }
  const country = sqlColumnEquals(sql, "country");
  if (country !== null) {
    rows = rows.filter((fixture) => fixture.country === country);
  }
  const device = sqlColumnEquals(sql, "device");
  if (device !== null) {
    rows = rows.filter((fixture) => fixture.device === device);
  }
  const url = sqlStringEquals(sql, "positionCaseInsensitive\\(url_first,");
  if (url !== null) {
    rows = rows.filter((fixture) =>
      fixture.url_first.toLowerCase().includes(url.toLowerCase()),
    );
  }
  const featureKey = sqlStringEquals(sql, "has\\(feature_keys,");
  if (featureKey !== null) {
    rows = rows.filter((fixture) => fixture.feature_keys.includes(featureKey));
  }
  const experimentKey = sqlStringEquals(sql, "has\\(experiment_keys,");
  if (experimentKey !== null) {
    rows = rows.filter((fixture) =>
      fixture.experiment_keys.includes(experimentKey),
    );
  }
  const minDuration = sqlNumberCompare(sql, "duration_ms", ">=");
  if (minDuration !== null) {
    rows = rows.filter((fixture) => fixture.duration_ms >= minDuration);
  }
  const maxDuration = sqlNumberCompare(sql, "duration_ms", "<=");
  if (maxDuration !== null) {
    rows = rows.filter((fixture) => fixture.duration_ms <= maxDuration);
  }
  const minEvents = sqlNumberCompare(sql, "event_count", ">=");
  if (minEvents !== null) {
    rows = rows.filter((fixture) => fixture.event_count >= minEvents);
  }
  const maxEvents = sqlNumberCompare(sql, "event_count", "<=");
  if (maxEvents !== null) {
    rows = rows.filter((fixture) => fixture.event_count <= maxEvents);
  }

  rows.sort((a, b) => (a.started_at < b.started_at ? 1 : -1));
  const take = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? rows.length);
  const skip = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? 0);
  return rows.slice(skip, skip + take);
}

describe("GET /session-replay view permission", () => {
  const { app, isReady } = setupApp();
  let actorEmail = VIEWER.email;
  let runQuerySpy: jest.SpiedFunction<ClickHouse["runQuery"]> | undefined;

  function installSessionMiddleware(): void {
    const middleware = getAuthConnection().middleware as jest.Mock & {
      session?: { email: string };
    };
    if (middleware.session) middleware.session.email = actorEmail;
    middleware.mockImplementation((req, _res, next) => {
      req.user = {
        email: actorEmail,
        email_verified: true,
        name: "Member",
      };
      next();
    });
  }

  beforeEach(async () => {
    await isReady;
    actorEmail = VIEWER.email;
    const control = lookupControl();
    control.includeLate = false;
    control.calls = 0;
    eventsMock.mockClear();

    runQuerySpy?.mockRestore();
    runQuerySpy = jest
      .spyOn(ClickHouse.prototype, "runQuery")
      .mockImplementation(async (sql: string): Promise<QueryResponse> => {
        return { rows: rowsMatchingSessionReplaySql(sql) };
      });

    installSessionMiddleware();

    await mongoose.model("User").create(
      [READER, SCOPED, SPLIT, VIEWER].map((member) => ({
        id: member.id,
        email: member.email,
        name: member.id,
        verified: true,
        dateCreated: new Date("2026-04-01T00:00:00.000Z"),
      })),
    );

    await mongoose.model("Organization").create({
      id: ORG_ID,
      name: "Replay Authz",
      ownerEmail: VIEWER.email,
      url: "",
      dateCreated: new Date("2026-04-01T00:00:00.000Z"),
      invites: [],
      settings: {
        environments: [
          {
            id: "production",
            description: "",
            toggleOnList: true,
            defaultState: true,
          },
        ],
      },
      members: [
        {
          id: READER.id,
          role: "readonly",
          limitAccessByEnvironment: false,
          environments: [],
        },
        {
          id: SCOPED.id,
          role: "noaccess",
          limitAccessByEnvironment: false,
          environments: [],
          projectRoles: [
            {
              project: "proj_b",
              role: "readonly",
              limitAccessByEnvironment: false,
              environments: [],
            },
          ],
        },
        {
          id: SPLIT.id,
          role: "readonly",
          limitAccessByEnvironment: false,
          environments: [],
          projectRoles: [
            {
              project: "proj_a",
              role: "admin",
              limitAccessByEnvironment: false,
              environments: [],
            },
          ],
        },
        {
          id: VIEWER.id,
          role: "admin",
          limitAccessByEnvironment: false,
          environments: [],
        },
      ],
    });

    await mongoose.model("DataSource").create({
      id: "ds_replay",
      name: "Managed warehouse",
      organization: ORG_ID,
      dateCreated: new Date("2026-04-01T00:00:00.000Z"),
      dateUpdated: new Date("2026-04-01T00:00:00.000Z"),
      type: "growthbook_clickhouse",
      params: encryptParams({}),
      projects: [],
      settings: {},
    });

    await mongoose
      .model<SDKConnectionInterface>("SdkConnection")
      .create([
        connection("sdk_a", "sdk-a", ["proj_a"]),
        connection("sdk_b", "sdk-b", ["proj_b"]),
        connection("sdk_both", "sdk-both", ["proj_a", "proj_b"]),
        connection("sdk_all", "sdk-all", []),
      ]);
  });

  afterEach(() => {
    runQuerySpy?.mockRestore();
    runQuerySpy = undefined;
  });

  async function getAs(
    member: { email: string },
    path: string,
    { includeLate = false }: { includeLate?: boolean } = {},
  ) {
    actorEmail = member.email;
    installSessionMiddleware();
    const control = lookupControl();
    control.includeLate = includeLate;
    control.calls = 0;
    return request(app).get(path).set("x-organization", ORG_ID);
  }

  function ids(sessions: ListedSession[] | undefined): string[] {
    return (sessions ?? []).map((session) => session.id).sort();
  }

  function leakedMarkers(body: unknown, allowed: string[]): string[] {
    const text = JSON.stringify(body);
    return PRIVATE_MARKERS.filter(
      (marker) => text.includes(marker) && !allowed.includes(marker),
    );
  }

  it("returns recorded browsing metadata to a member who can view replays", async () => {
    const response = await getAs(VIEWER, "/session-replay");

    expect(response.status).toBe(200);
    expect(ids(response.body.sessions)).toEqual(
      ["sess_a", "sess_all", "sess_b", "sess_both"].sort(),
    );
    const sessionA = (response.body.sessions as ListedSession[]).find(
      (session) => session.id === "sess_a",
    );
    expect(sessionA).toMatchObject({
      userId: "end-user-a",
      attributes: { email: "end-user-a@shop.example" },
      urlsVisited: [
        "https://shop.example/account/a",
        "https://shop.example/account/a/next",
      ],
      urlFirst: "https://shop.example/account/a",
      pageTitle: "Account A",
      userAgent: "Mozilla/5.0 (end-user-a)",
      country: "US",
    });
    expect(ids(response.body.sessions)).not.toContain(LATE_SESSION_ID);
  });

  it("hides recorded browsing metadata from a read-only member", async () => {
    const response = await getAs(READER, "/session-replay", {
      includeLate: true,
    });

    expect(response.status).toBe(200);
    expect(ids(response.body.sessions)).toEqual([]);
    expect(leakedMarkers(response.body, [])).toEqual([]);
  });

  it("hides recorded browsing metadata from a member with only project read access", async () => {
    const response = await getAs(SCOPED, "/session-replay", {
      includeLate: true,
    });

    expect(response.status).toBe(200);
    expect(ids(response.body.sessions)).toEqual([]);
    expect(leakedMarkers(response.body, [])).toEqual([]);
  });

  // viewSessionReplay is a read-only permission, so a connection is viewable
  // when ANY of its projects grants it. SPLIT is admin on proj_a only, so the
  // proj_a connection, the proj_a+proj_b connection, and the all-projects
  // connection are all admitted; the proj_b-only connection is not.
  it("admits every SDK connection that touches a project granting view session replay", async () => {
    const response = await getAs(SPLIT, "/session-replay", {
      includeLate: true,
    });

    expect(response.status).toBe(200);
    expect(ids(response.body.sessions)).toEqual(
      ["sess_a", "sess_all", "sess_both"].sort(),
    );
    expect(ids(response.body.sessions)).not.toContain("sess_b");
    const returned = (response.body.sessions as ListedSession[]) ?? [];
    expect(returned.map((session) => session.userId)).not.toContain(
      "end-user-b",
    );
    expect(returned.flatMap((session) => session.urlsVisited)).not.toContain(
      "https://shop.example/account/b",
    );
    const sessionA = (response.body.sessions as ListedSession[]).find(
      (session) => session.id === "sess_a",
    );
    expect(sessionA?.userId).toBe("end-user-a");
    expect(sessionA?.urlsVisited).toContain("https://shop.example/account/a");
  });

  // The project query param narrows an already-authorized set; it is not itself
  // a permission boundary. Filtering to proj_b — which SPLIT can read but holds
  // no replay grant on — still cannot reach the proj_b-only connection. It does
  // surface the connections spanning proj_a, which is the documented cost of
  // scoping replay authority by SDK connection rather than by session.
  it("cannot reach a project-scoped connection through the project filter", async () => {
    const response = await getAs(SPLIT, "/session-replay?project=proj_b", {
      includeLate: true,
    });

    expect(response.status).toBe(200);
    expect(ids(response.body.sessions)).not.toContain("sess_b");
    expect(ids(response.body.sessions)).toEqual(
      ["sess_all", "sess_both"].sort(),
    );
    const returned = (response.body.sessions as ListedSession[]) ?? [];
    expect(returned.map((session) => session.userId)).not.toContain(
      "end-user-b",
    );
    expect(returned.flatMap((session) => session.urlsVisited)).not.toContain(
      "https://shop.example/account/b",
    );
  });

  it("keeps one recording behind view session replay for a member who can read the project", async () => {
    const response = await getAs(SCOPED, "/session-replay/sess_b", {
      includeLate: true,
    });

    expect(response.status).toBe(404);
    expect(response.body.message).toBe("Session not found");
    expect(eventsMock).not.toHaveBeenCalled();
    expect(leakedMarkers(response.body, [])).toEqual([]);
  });

  it("returns one recording to a member who can view session replay", async () => {
    const response = await getAs(VIEWER, "/session-replay/sess_a");

    expect(response.status).toBe(200);
    expect(response.body.metadata.userId).toBe("end-user-a");
    expect(response.body.metadata.urlsVisited).toContain(
      "https://shop.example/account/a",
    );
    expect(response.body.events.length).toBeGreaterThan(0);
    expect(eventsMock).toHaveBeenCalledTimes(1);
  });
});
