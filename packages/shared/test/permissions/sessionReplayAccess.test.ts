import {
  MemberRoleWithProjects,
  OrganizationInterface,
  ProjectMemberRole,
  Role,
} from "shared/types/organization";
import { getRolePermissions, Permissions } from "../../src/permissions";

const customRoles: Role[] = [
  {
    id: "sessionReplayFull",
    description: "View and delete replays",
    policies: ["ReadData", "SessionReplayFullAccess"],
  } as unknown as Role,
];

const org = {
  id: "org_1",
  customRoles,
  settings: { environments: [{ id: "production", description: "" }] },
} as unknown as OrganizationInterface;

const rule = (project: string, role: string): ProjectMemberRole => ({
  project,
  role,
  limitAccessByEnvironment: false,
  environments: [],
});

const permissionsFor = (info: MemberRoleWithProjects) =>
  new Permissions(getRolePermissions(info, org, []));

const noaccess = {
  role: "noaccess",
  limitAccessByEnvironment: false,
  environments: [],
};

/** Holds the view policy in prj_a only — the case the nav filter turns on. */
const engineerOfA = permissionsFor({
  ...noaccess,
  projectRoles: [rule("prj_a", "engineer")],
});
const globalEngineer = permissionsFor({ ...noaccess, role: "engineer" });
const collaborator = permissionsFor({ ...noaccess, role: "collaborator" });

describe("the page gate matches the sidebar nav", () => {
  it.each([
    ["engineer in prj_a", engineerOfA, true],
    ["engineer org-wide", globalEngineer, true],
    ["collaborator", collaborator, false],
  ])("%s", (_label, permissions, expected) => {
    expect(permissions.canViewSessionReplay({})).toBe(expected);
    expect(permissions.canViewSessionReplay({ projects: [] })).toBe(expected);
    expect(permissions.canViewSessionReplay(null)).toBe(expected);
  });
});

describe("authority scopes each SDK connection to its own projects", () => {
  it("admits a connection in a granted project and refuses one outside it", () => {
    expect(engineerOfA.canViewSessionReplay({ projects: ["prj_a"] })).toBe(
      true,
    );
    expect(engineerOfA.canViewSessionReplay({ projects: ["prj_b"] })).toBe(
      false,
    );
  });

  it("admits a multi-project connection on a single granted project", () => {
    expect(
      engineerOfA.canViewSessionReplay({ projects: ["prj_a", "prj_b"] }),
    ).toBe(true);
  });

  it("gives an org-wide grant every connection", () => {
    expect(globalEngineer.canViewSessionReplay({ projects: ["prj_b"] })).toBe(
      true,
    );
  });

  it("gives a collaborator none of them", () => {
    expect(collaborator.canViewSessionReplay({ projects: ["prj_a"] })).toBe(
      false,
    );
  });
});

describe("a readable connection implies a readable page", () => {
  const connections = [
    { key: "ck_a", projects: ["prj_a"] },
    { key: "ck_b", projects: ["prj_b"] },
    // No projects means all projects.
    { key: "ck_all", projects: [] as string[] },
  ];

  it.each([
    ["engineer in prj_a", engineerOfA, ["ck_a", "ck_all"]],
    ["engineer org-wide", globalEngineer, ["ck_a", "ck_b", "ck_all"]],
    ["collaborator", collaborator, []],
  ])("%s", (_label, permissions, expectedKeys) => {
    const readable = connections
      .filter((c) => permissions.canViewSessionReplay({ projects: c.projects }))
      .map((c) => c.key);

    expect(readable).toEqual(expectedKeys);
    expect(permissions.canViewSessionReplay({})).toBe(readable.length > 0);
  });
});

describe("delete does not inherit the read-only union", () => {
  const replayAdminOfA = permissionsFor({
    ...noaccess,
    projectRoles: [rule("prj_a", "sessionReplayFull")],
  });

  it("opens the unscoped view check but not the unscoped delete check", () => {
    expect(replayAdminOfA.canViewSessionReplay({})).toBe(true);
    expect(replayAdminOfA.canDeleteSessionReplay({})).toBe(false);
  });

  it("scopes delete to the granted project only", () => {
    expect(replayAdminOfA.canDeleteSessionReplay({ projects: ["prj_a"] })).toBe(
      true,
    );
    expect(replayAdminOfA.canDeleteSessionReplay({ projects: ["prj_b"] })).toBe(
      false,
    );
    // `every`, not `some`: one ungranted project in the span refuses.
    expect(
      replayAdminOfA.canDeleteSessionReplay({ projects: ["prj_a", "prj_b"] }),
    ).toBe(false);
  });

  it("never gives the view policy a delete", () => {
    expect(engineerOfA.canDeleteSessionReplay({ projects: ["prj_a"] })).toBe(
      false,
    );
    expect(globalEngineer.canDeleteSessionReplay({})).toBe(false);
  });
});

describe("default roles hold the view policy", () => {
  it.each([
    ["admin", true],
    ["experimenter", true],
    ["engineer", true],
    ["gbDefault_projectAdmin", true],
    ["analyst", false],
    ["collaborator", false],
    ["readonly", false],
    ["visualEditor", false],
    ["noaccess", false],
  ])("%s", (role, expected) => {
    expect(permissionsFor({ ...noaccess, role }).canViewSessionReplay({})).toBe(
      expected,
    );
  });
});
