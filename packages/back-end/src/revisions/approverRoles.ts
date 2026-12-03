import { omit } from "lodash";
import { isExpired } from "shared/api-key-expiration";
import { approvalRoleIds } from "shared/permissions";
import type { MemberRoleWithProjects } from "shared/types/organization";
import type { TeamInterface } from "shared/types/team";
import type { EventUser } from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import { getOrgApiKey } from "back-end/src/services/organizations";

// Each approver's current role: a member's, or an org key's own. Keys belong
// to no team, so they never satisfy a team rule. A key that is gone, disabled
// or expired covers nothing.
export async function getApproverRoles(
  context: Context,
  approverIds: string[],
): Promise<Map<string, MemberRoleWithProjects | null>> {
  const members = context.org.members ?? [];
  const entries = await Promise.all(
    [...new Set(approverIds)].map(
      async (id): Promise<[string, MemberRoleWithProjects | null]> => {
        const member = members.find((m) => m.id === id);
        if (member) return [id, member];
        const key = await getOrgApiKey(context.org, id);
        if (
          !key?.role ||
          key.userId ||
          key.disabled ||
          isExpired(key.expiresAt)
        ) {
          return [id, null];
        }
        return [
          id,
          {
            role: key.role,
            limitAccessByEnvironment: !!key.limitAccessByEnvironment,
            environments: key.environments ?? [],
            additionalRoles: key.additionalRoles,
            projectRoles: key.projectRoles,
          },
        ];
      },
    ),
  );
  return new Map(entries);
}

export type RevisionApproverRoles = {
  roles: Record<string, MemberRoleWithProjects | null>;
  teams: Omit<TeamInterface, "members">[];
};

// The roles behind one revision's reviews, and the teams they hold, so the
// review panel judges coverage the way publishing does. Limited to the
// requested ids that actually reviewed this revision.
export async function getRevisionApproverRoles(
  context: Context,
  reviews: { userId?: string | null; user?: EventUser | null }[],
  requestedIds: string[],
): Promise<RevisionApproverRoles> {
  const reviewerIds = new Set(
    approvalRoleIds(
      reviews.flatMap((r) =>
        r.userId ? [{ userId: r.userId, user: r.user ?? undefined }] : [],
      ),
    ),
  );
  const roles = await getApproverRoles(
    context,
    requestedIds.filter((id) => reviewerIds.has(id)).slice(0, 100),
  );
  const teamIds = new Set<string>();
  const out: RevisionApproverRoles["roles"] = {};
  roles.forEach((role, id) => {
    out[id] = role && {
      role: role.role,
      limitAccessByEnvironment: role.limitAccessByEnvironment,
      environments: role.environments,
      teams: role.teams,
      additionalRoles: role.additionalRoles,
      projectRoles: role.projectRoles,
    };
    role?.teams?.forEach((t) => teamIds.add(t));
  });
  const teams = (context.teams ?? [])
    .filter((t) => teamIds.has(t.id))
    .map((team) => omit(team, "members"));
  return { roles: out, teams };
}
