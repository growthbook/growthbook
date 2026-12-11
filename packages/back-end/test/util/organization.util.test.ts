import type { ExpandedMember, Member } from "shared/types/organization";
import type { TeamInterface } from "shared/types/team";
import {
  normalizeInviteEmail,
  summarizeMembersForViewer,
} from "back-end/src/util/organization.util";

describe("summarizeMembersForViewer", () => {
  const raw = (id: string, teams: string[]): Member => ({
    id,
    role: "engineer",
    limitAccessByEnvironment: true,
    environments: ["production"],
    teams,
    projectRoles: [
      {
        project: "prj_1",
        role: "admin",
        limitAccessByEnvironment: false,
        environments: [],
      },
    ],
    lastLoginDate: new Date("2026-01-01"),
  });
  const expanded = (m: Member): ExpandedMember => ({
    ...m,
    email: `${m.id}@example.com`,
    name: `Name ${m.id}`,
    verified: true,
  });
  const team = (id: string, members: string[]): TeamInterface => ({
    id,
    organization: "org_1",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: `Team ${id}`,
    createdBy: "u_admin",
    description: "desc",
    role: "admin",
    limitAccessByEnvironment: false,
    environments: [],
    members,
    managedByIdp: false,
    defaultProject: "prj_1",
  });

  const rawMembers = [raw("u_me", ["t_mine"]), raw("u_other", ["t_other"])];
  const result = summarizeMembersForViewer({
    viewerId: "u_me",
    members: rawMembers.map(expanded),
    rawMembers,
    teams: [team("t_mine", ["u_me", "u_other"]), team("t_other", ["u_other"])],
  });

  it("keeps the viewer's own entries complete", () => {
    expect(result.members[0]).toEqual(expanded(rawMembers[0]));
    expect(result.rawMembers[0]).toEqual(rawMembers[0]);
  });

  it("reduces other members to id, name and email", () => {
    expect(result.members[1]).toEqual({
      id: "u_other",
      name: "Name u_other",
      email: "u_other@example.com",
    });
    expect(result.rawMembers[1]).toEqual({ id: "u_other" });
  });

  it("keeps the viewer's teams without listing other members", () => {
    expect(result.teams[0]).toEqual({
      ...team("t_mine", []),
      dateCreated: expect.any(Date),
      dateUpdated: expect.any(Date),
      members: ["u_me"],
    });
  });

  it("reduces other teams to their name and default project", () => {
    expect(result.teams[1]).toEqual({
      id: "t_other",
      name: "Team t_other",
      description: "desc",
      defaultProject: "prj_1",
    });
  });
});

describe("normalizeInviteEmail", () => {
  it.each([
    ["user@example.com", "user@example.com"],
    ["User@Example.COM", "user@example.com"],
    ["  user@example.com  ", "user@example.com"],
    ["user@example.com;", "user@example.com"],
    [";, user@example.com ,;\n\t", "user@example.com"],
    ["user@example.com, ", "user@example.com"],
    ["a;b@example.com", "a;b@example.com"],
    [" ;, ", ""],
    ["", ""],
  ])("%j -> %j", (input, expected) => {
    expect(normalizeInviteEmail(input)).toBe(expected);
  });

  it("finishes quickly on long runs of separators", () => {
    const input = "\t".repeat(200000) + "x" + ";".repeat(200000) + "y";
    const start = Date.now();
    expect(normalizeInviteEmail(input)).toBe(input.trim().toLowerCase());
    expect(Date.now() - start).toBeLessThan(500);
  });
});
