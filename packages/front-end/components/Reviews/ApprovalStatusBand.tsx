import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import {
  PiCheckBold,
  PiClockBold,
  PiExclamationMarkBold,
  PiSpinnerGap,
  PiUserCheckBold,
  PiUsersThreeBold,
  PiWarningBold,
} from "react-icons/pi";
import Link from "@/ui/Link";
import NoticeBanner from "@/components/Reviews/NoticeBanner";

type ApproverTeam = { id: string; name: string };
// One entry per rule; any of its teams satisfies that rule.
type UnmetTeams = ApproverTeam[][];
// Targeting projects still owed an approval from one of their own reviewers.
// `name` is null when the viewer cannot read the project.
type UnmetProjects = { id: string; name: string | null }[];
type ReviewFootprint = { scope: string; environments?: readonly string[] };
// Every required sign-off, met or not, for to-do rows.
type TeamRule = { teams: ApproverTeam[]; met: boolean };
type ProjectRule = { id: string; name: string | null; met: boolean };

export type ReviewTodoSummary = {
  tone: "draft" | "waiting" | "changes" | "approved";
  detail: string | null;
};

const TODO_ICON: Record<
  ReviewTodoSummary["tone"],
  { icon: JSX.Element; color: string }
> = {
  draft: { icon: <PiUserCheckBold />, color: "gray" },
  waiting: { icon: <PiClockBold />, color: "amber" },
  changes: { icon: <PiExclamationMarkBold />, color: "red" },
  approved: { icon: <PiCheckBold />, color: "green" },
};

// "Finance or Dream Team"
function describeApproverTeams(teams: ApproverTeam[]) {
  return teams.map((t) => t.name).join(" or ");
}

// Every rule must be satisfied; any of a rule's teams satisfies it:
// "Finance and (Payments or Dream Team)".
function describeUnmet(unmet: UnmetTeams) {
  return unmet
    .map((teams) =>
      teams.length > 1 && unmet.length > 1
        ? `(${describeApproverTeams(teams)})`
        : describeApproverTeams(teams),
    )
    .join(" and ");
}

// "a reviewer in the Platform Project and a reviewer in the Config Server Project"
function describeProjects(projects: UnmetProjects) {
  const named = projects.filter((p) => p.name);
  const hidden = projects.length - named.length;
  return [
    ...named.map((p) => `a reviewer in the ${p.name} Project`),
    ...(hidden === 1
      ? ["a reviewer in a Project you don't have access to"]
      : hidden > 1
        ? [`reviewers in ${hidden} Projects you don't have access to`]
        : []),
  ].join(" and ");
}

function describeOwed(unmet: UnmetTeams, unmetProjects: UnmetProjects) {
  return [
    unmet.length > 0 ? describeUnmet(unmet) : null,
    unmetProjects.length > 0 ? describeProjects(unmetProjects) : null,
  ]
    .filter((part): part is string => !!part)
    .join(" and ");
}

export function approvalOwedText({
  approved,
  covered,
  unmet,
  unmetProjects = [],
}: {
  approved: boolean;
  // Some approval reaches everything the draft changes.
  covered: boolean;
  unmet: UnmetTeams;
  unmetProjects?: UnmetProjects;
}): string | null {
  const owed = describeOwed(unmet, unmetProjects);
  if (owed) return `Needs approval from ${owed}`;
  if (!approved) return "Needs approval";
  return covered
    ? null
    : "Needs an approval that covers everything this draft changes";
}

// What a publish will take: what the draft reaches, and who must sign off.
// Both halves are voiced whenever they apply.
function RequirementLine({
  footprint,
  unmet,
  unmetProjects = [],
}: {
  footprint?: ReviewFootprint;
  unmet: UnmetTeams;
  unmetProjects?: UnmetProjects;
}) {
  const envs =
    footprint?.scope === "environments" ? (footprint.environments ?? []) : null;
  const teams = describeOwed(unmet, unmetProjects);
  // Only "everywhere" (a global value change) truly lands in every
  // environment. "unbound" is metadata-only and "any" sanctions nothing, so
  // neither claims reach.
  const reach = envs?.length ? (
    <>
      changes <strong>{envs.join(", ")}</strong>
    </>
  ) : footprint?.scope === "everywhere" ? (
    <>
      changes <strong>every environment</strong>
    </>
  ) : null;

  if (reach) {
    return (
      <div>
        This draft {reach}
        {teams ? <> — requires approval from {teams}.</> : "."}
      </div>
    );
  }
  return teams ? <div>Requires approval from {teams}.</div> : null;
}

// The approval half of the publish lifecycle as one NoticeBanner, sharing the
// chrome of the divergence/conflict notices. Severity follows the phase.
export default function ApprovalStatusBand({
  phase,
  footprint,
  unmet,
  unmetProjects,
  showSelfApprovalNote,
  canRecallReview,
  recallDisabled,
  onRecallReview,
  coverageMessage,
  todo = null,
  teamRules = [],
  projectRules = [],
  bypassed = false,
}: {
  // draft: review will be required; waiting: review requested, viewer can't
  // review; gated: approved but a publish gate (teams/coverage) is unmet;
  // approved: nothing left to approve (to-do rows only).
  phase: "draft" | "waiting" | "gated" | "approved";
  footprint?: ReviewFootprint;
  unmet: UnmetTeams;
  unmetProjects?: UnmetProjects;
  // Only for a contributor who didn't create the draft: the org's
  // self-approval setting blocks them, which isn't self-evident. A sole
  // author already knows they can't approve their own draft.
  showSelfApprovalNote?: boolean;
  canRecallReview?: boolean;
  recallDisabled?: boolean;
  onRecallReview?: () => Promise<void> | void;
  coverageMessage?: string | null;
  // Draws the band as a row of a to-do list, worded from this summary.
  todo?: ReviewTodoSummary | null;
  // With todo: each required team rule and targeting project as its own row.
  teamRules?: TeamRule[];
  projectRules?: ProjectRule[];
  // With todo: an admin is publishing past whatever is still owed.
  bypassed?: boolean;
}) {
  const [recalling, setRecalling] = useState(false);

  const selfApprovalNote = showSelfApprovalNote && (
    <div>You can&apos;t approve a draft you contributed to.</div>
  );
  // A stale/uncovered approval can exist in any phase (e.g. changes were
  // requested after an approval that no longer counts) — always explain it.
  const coverageNote = coverageMessage && <div>{coverageMessage}</div>;

  if (todo) {
    // Required teams and projects get rows of their own, so only a coverage
    // shortfall still blocks from the review row.
    const blocked = phase === "gated" && !!coverageMessage;
    const { icon, color } = blocked
      ? { icon: <PiWarningBold />, color: "amber" }
      : TODO_ICON[todo.tone];
    const bypassNote = bypassed && (
      <div style={{ color: "var(--red-11)" }}>(admin bypassed)</div>
    );
    const owedColor = todo.tone === "approved" ? "amber" : "gray";
    // Only its own row's teams can meet a team rule, so naming everyone asked
    // would offer approvals that don't unblock the publish.
    const detail =
      todo.tone === "waiting" && teamRules.some((rule) => !rule.met)
        ? null
        : todo.detail;
    return (
      <>
        <NoticeBanner
          todo
          icon={icon}
          iconColor={color}
          title={
            blocked
              ? "Publishing is blocked"
              : todo.tone === "approved"
                ? "Approved"
                : "Review required to publish"
          }
          body={
            <>
              {!blocked && detail && <div>{detail}</div>}
              {coverageNote}
              {selfApprovalNote}
              {(blocked || todo.tone !== "approved") && bypassNote}
            </>
          }
        />
        {[
          ...teamRules.map((rule) => ({
            key: rule.teams.map((t) => t.id).join(","),
            met: rule.met,
            title: `Approval from ${describeApproverTeams(rule.teams)}`,
          })),
          ...projectRules.map((project) => ({
            key: project.id,
            met: project.met,
            title: project.name
              ? `Approval from a ${project.name} Project reviewer`
              : "Approval from a reviewer in a Project you don't have access to",
          })),
        ].map(({ key, met, title }) => (
          <NoticeBanner
            key={key}
            todo
            icon={met ? <PiCheckBold /> : <PiUsersThreeBold />}
            iconColor={met ? "green" : owedColor}
            title={title}
            body={!met && bypassNote}
          />
        ))}
      </>
    );
  }

  if (phase === "approved") return null;

  if (phase === "draft") {
    return (
      <NoticeBanner
        icon={<PiUserCheckBold />}
        iconColor="gray"
        title="Review required to publish"
        body={
          <>
            <RequirementLine
              footprint={footprint}
              unmet={unmet}
              unmetProjects={unmetProjects}
            />
            {coverageNote}
            {selfApprovalNote}
          </>
        }
      />
    );
  }

  if (phase === "gated") {
    return (
      <NoticeBanner
        icon={<PiWarningBold />}
        iconColor="amber"
        title="Publishing is blocked"
        body={
          <>
            <RequirementLine
              footprint={footprint}
              unmet={unmet}
              unmetProjects={unmetProjects}
            />
            {coverageNote}
          </>
        }
      />
    );
  }

  const inactive = recallDisabled || recalling;
  return (
    <>
      <NoticeBanner
        icon={<PiSpinnerGap />}
        iconColor="amber"
        title="Waiting for a reviewer"
        body={
          <>
            <RequirementLine
              footprint={footprint}
              unmet={unmet}
              unmetProjects={unmetProjects}
            />
            {coverageNote}
            {selfApprovalNote}
          </>
        }
      />
      {canRecallReview && onRecallReview && (
        <Flex justify="center" mt="3">
          <Link
            color={inactive ? "gray" : undefined}
            style={inactive ? { pointerEvents: "none" } : undefined}
            aria-disabled={inactive}
            onClick={
              inactive
                ? undefined
                : async () => {
                    setRecalling(true);
                    try {
                      await onRecallReview();
                    } finally {
                      setRecalling(false);
                    }
                  }
            }
          >
            Revert to draft
          </Link>
        </Flex>
      )}
    </>
  );
}
