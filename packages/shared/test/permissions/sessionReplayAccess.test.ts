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
    { label: "engineer in prj_a", permissions: engineerOfA, expected: true },
    { label: "engineer org-wide", permissions: globalEngineer, expected: true },
    { label: "collaborator", permissions: collaborator, expected: false },
  ])("$label", ({ permissions, expected }) => {
    expect(permissions.canViewSomeSessionReplays()).toBe(expected);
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

  it("refuses a multi-project connection unless every project grants", () => {
    expect(
      engineerOfA.canViewSessionReplay({ projects: ["prj_a", "prj_b"] }),
    ).toBe(false);
  });

  it("gives an org-wide grant every connection", () => {
    expect(globalEngineer.canViewSessionReplay({ projects: ["prj_b"] })).toBe(
      true,
    );
  });

  it("refuses an All Projects connection when a Project role withholds access", () => {
    const engineerDeniedB = permissionsFor({
      ...noaccess,
      role: "engineer",
      projectRoles: [rule("prj_b", "noaccess")],
    });
    expect(engineerDeniedB.canViewSessionReplay({ projects: ["prj_a"] })).toBe(
      true,
    );
    expect(engineerDeniedB.canViewSessionReplay({ projects: [] })).toBe(false);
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
    {
      label: "engineer in prj_a",
      permissions: engineerOfA,
      expectedKeys: ["ck_a"],
    },
    {
      label: "engineer org-wide",
      permissions: globalEngineer,
      expectedKeys: ["ck_a", "ck_b", "ck_all"],
    },
    { label: "collaborator", permissions: collaborator, expectedKeys: [] },
  ])("$label", ({ permissions, expectedKeys }) => {
    const readable = connections
      .filter((c) => permissions.canViewSessionReplay({ projects: c.projects }))
      .map((c) => c.key);

    expect(readable).toEqual(expectedKeys);
  });

  it("opens the page for a project grantee who can still see no org-wide connection", () => {
    expect(engineerOfA.canViewSomeSessionReplays()).toBe(true);
    expect(engineerOfA.canViewSessionReplay({ projects: [] })).toBe(false);
  });
});

describe("view and delete are scoped the same way", () => {
  const replayAdminOfA = permissionsFor({
    ...noaccess,
    projectRoles: [rule("prj_a", "sessionReplayFull")],
  });

  it("refuses both unscoped checks for a project-only grant", () => {
    expect(replayAdminOfA.canViewSessionReplay({})).toBe(false);
    expect(replayAdminOfA.canDeleteSessionReplay({})).toBe(false);
    // ...while the control-side gate still opens the page.
    expect(replayAdminOfA.canViewSomeSessionReplays()).toBe(true);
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
    ["analyst", true],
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
