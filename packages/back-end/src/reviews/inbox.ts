import {
  liveReviewers,
  reviewerEntries,
  reviewerKey,
  reviewerRef,
  type Revision,
  reviewerState,
  ReviewerState,
  ReviewerVerdict,
  type PreviousVerdict,
  askFulfilled,
  teamMembersLookup,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
} from "shared/enterprise";
import { teamsForMember } from "shared/permissions";
import {
  eventUserPersonId,
  type NotificationEntity,
  type RequestedReviewer,
  type ReviewerRef,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import {
  FeatureReviewInboxRow,
  getFeatureReviewInboxRows,
} from "back-end/src/models/FeatureRevisionModel";
import { getFeaturesByIds } from "back-end/src/models/FeatureModel";
import { hydrateRefs } from "back-end/src/notifications/hydrate";
import { refKey, reviewerEntity } from "back-end/src/notifications/entities";
import type { EntityRef, Hydrated } from "back-end/src/notifications/types";
import { featurePublishEnvironmentIds } from "back-end/src/services/featurePublishGates";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { featureLogComment } from "back-end/src/reviews/adapters/feature";
import { revisionComments } from "back-end/src/reviews/adapters/generic";
import {
  featureDraftEnvironments,
  genericDraftEnvironments,
} from "back-end/src/reviews/footprint";

export const inboxLanes = [
  "need",
  "again",
  "yours",
  "waiting",
  "ready",
] as const;
export type InboxLane = (typeof inboxLanes)[number];

const IN_REVIEW = new Set(["pending-review", "changes-requested", "approved"]);

export type ClassifyInput = {
  status: string;
  authorId: string | null;
  reviewers: RequestedReviewer[];
  verdicts: ReviewerVerdict[];
  me: string;
  myTeamIds: string[];
  membersOf: (teamId: string) => string[];
};

// Which lane a revision sits in for me, or null. Reviewer lanes win over
// author lanes; a team ask another member already answered is not mine.
export function classifyRow(input: ClassifyInput): InboxLane | null {
  const { status, authorId, verdicts, me, myTeamIds, membersOf } = input;
  const reviewers = liveReviewers(input.reviewers);
  const mine = verdicts.filter((v) => v.userId === me);
  const mineToAnswer = (r: RequestedReviewer) =>
    r.type === "user" ? r.userId === me : myTeamIds.includes(r.teamId);
  const open = (r: RequestedReviewer) => !askFulfilled(r, verdicts, membersOf);
  const asked = reviewers.some(
    (r) => mineToAnswer(r) && (r.type === "user" || open(r)),
  );
  // Asked again after my verdict: the ask is open though I reviewed.
  const reasked = reviewers.some((r) => mineToAnswer(r) && open(r));

  if (IN_REVIEW.has(status) && authorId !== me) {
    const own = reviewerState({ type: "user", userId: me }, mine);
    if (own === "stale" && (asked || mine.length)) return "again";
    if (own === "awaiting" && asked) return "need";
    if ((own === "approved" || own === "changes") && reasked) return "again";
  }

  if (authorId === me) {
    if (status === "draft" || status === "changes-requested") return "yours";
    if (status === "pending-review") return "waiting";
    if (status === "approved") return "ready";
  }
  return null;
}

export type InboxReviewer = ReviewerRef & {
  name: string;
  state: ReviewerState;
  // The verdict given before a re-request, while the ask is open again.
  previousState: PreviousVerdict | null;
};

export type InboxItem = {
  engine: "feature" | "generic";
  ref: string;
  target: NotificationEntity;
  lane: InboxLane;
  status: string;
  name: string;
  title: string | null;
  parent: { type: string; key: string; name: string } | null;
  version: number | null;
  author: { id: string; name: string } | null;
  reviewers: InboxReviewer[];
  reviewRequestedAt: Date | null;
  lastActivityAt: Date;
  // Where publishing this draft lands; [] when it binds to no environment.
  environments: string[];
  commentCount: number;
};

type Candidate = Omit<
  InboxItem,
  | "lane"
  | "name"
  | "title"
  | "parent"
  | "version"
  | "author"
  | "reviewers"
  | "environments"
  | "commentCount"
> & {
  authorId: string | null;
  requestedReviewers: RequestedReviewer[];
  verdicts: ReviewerVerdict[];
} & (
    | { engine: "feature"; draft: FeatureReviewInboxRow }
    | { engine: "generic"; draft: Revision }
  );

export type InboxCursor = { lastActivityAt: string; ref: string };

export function encodeInboxCursor(item: InboxItem): string {
  return Buffer.from(
    JSON.stringify({
      lastActivityAt: item.lastActivityAt.toISOString(),
      ref: `${item.engine}:${item.ref}`,
    }),
  ).toString("base64url");
}

export function decodeInboxCursor(
  cursor: string | undefined,
): InboxCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString());
    return typeof parsed?.lastActivityAt === "string" &&
      typeof parsed?.ref === "string"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function sortAndPage(
  items: InboxItem[],
  cursor: InboxCursor | null,
  limit: number,
): { items: InboxItem[]; nextCursor: string | null } {
  const key = (i: InboxItem) => `${i.engine}:${i.ref}`;
  const sorted = [...items].sort(
    (a, b) =>
      b.lastActivityAt.getTime() - a.lastActivityAt.getTime() ||
      (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0),
  );
  const start = cursor
    ? sorted.findIndex(
        (i) =>
          i.lastActivityAt.getTime() <
            new Date(cursor.lastActivityAt).getTime() ||
          (i.lastActivityAt.getTime() ===
            new Date(cursor.lastActivityAt).getTime() &&
            key(i) < cursor.ref),
      )
    : 0;
  if (start < 0) return { items: [], nextCursor: null };
  const page = sorted.slice(start, start + limit);
  return {
    items: page,
    nextCursor:
      start + limit < sorted.length && page.length
        ? encodeInboxCursor(page[page.length - 1])
        : null,
  };
}

async function loadCandidates(
  context: Context,
  reviewerKeys: string[],
  me: string,
): Promise<Candidate[]> {
  const [features, generic] = await Promise.all([
    getFeatureReviewInboxRows(context.org.id, reviewerKeys, me),
    context.models.revisions.getReviewInbox(reviewerKeys, me),
  ]);
  return [
    ...features.map(
      (r): Candidate => ({
        engine: "feature",
        draft: r,
        ref: `${r.featureId}:${r.version}`,
        target: { type: "feature", id: r.featureId, version: r.version },
        status: r.status,
        authorId: eventUserPersonId(r.createdBy),
        requestedReviewers: r.requestedReviewers ?? [],
        verdicts: verdictsFromFeatureReviews(r.reviews),
        reviewRequestedAt: r.reviewRequestedAt ?? null,
        lastActivityAt: r.lastActivityAt ?? r.dateUpdated,
      }),
    ),
    ...generic.map(
      (r): Candidate => ({
        engine: "generic",
        draft: r,
        ref: r.id,
        target: {
          type: r.target.type,
          id: r.target.id,
          revisionId: r.id,
        },
        status: r.status,
        authorId: r.authorId ?? null,
        requestedReviewers: r.requestedReviewers ?? [],
        verdicts: verdictsFromRevisionReviews(r.reviews),
        reviewRequestedAt: r.reviewRequestedAt ?? null,
        lastActivityAt: r.lastActivityAt ?? r.dateUpdated,
      }),
    ),
  ];
}

// A search over a person's requests: the item's name, its title or its
// author, ignoring case.
export function matchesInboxQuery(
  item: Pick<InboxItem, "name" | "title" | "author">,
  q: string,
): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [item.name, item.title ?? "", item.author?.name ?? ""].some((v) =>
    v.toLowerCase().includes(needle),
  );
}

export async function getInbox(
  context: Context,
  {
    lane,
    group,
    cursor,
    q,
    limit = 50,
  }: {
    lane: InboxLane | null;
    group: "none" | "parent";
    cursor: string | undefined;
    // Searches every page of the lane, not only the one shown.
    q?: string;
    limit?: number;
  },
) {
  const me = context.userId;
  if (!me) return { items: [], counts: {}, groups: null, nextCursor: null };
  const myTeamIds = teamsForMember(me, context.org, context.teams ?? []).map(
    (t) => t.id,
  );
  const membersOf = teamMembersLookup(context.org);
  const candidates = await loadCandidates(
    context,
    [
      reviewerKey({ type: "user", userId: me }),
      ...myTeamIds.map((teamId) => reviewerKey({ type: "team", teamId })),
    ],
    me,
  );

  const classified = candidates.flatMap((c) => {
    const l = classifyRow({
      status: c.status,
      authorId: c.authorId,
      reviewers: c.requestedReviewers,
      verdicts: c.verdicts,
      me,
      myTeamIds,
      membersOf,
    });
    return l ? [{ ...c, lane: l }] : [];
  });

  const reviewerRefs: EntityRef[] = classified.flatMap((c) => [
    ...liveReviewers(c.requestedReviewers).map(reviewerEntity),
    ...c.verdicts.map((v): EntityRef => ({ type: "user", id: v.userId })),
  ]);
  const hydrated = await hydrateRefs(context, [
    ...classified.map((c) => c.target),
    ...classified.flatMap((c): EntityRef[] =>
      c.authorId ? [{ type: "user", id: c.authorId }] : [],
    ),
    ...reviewerRefs,
  ]);
  const get = (ref: EntityRef): Hydrated | undefined =>
    hydrated.get(refKey(ref));

  const readable = classified.filter((c) => {
    const target = get(c.target);
    return !!target?.exists && !!target.canView;
  });
  const extras = await footprintsAndCounts(context, readable);

  const visible: InboxItem[] = readable.flatMap((c) => {
    const target = get(c.target);
    if (!target) return [];
    const extra = extras.get(`${c.engine}:${c.ref}`);
    return [
      {
        engine: c.engine,
        ref: c.ref,
        target: c.target,
        lane: c.lane,
        status: c.status,
        name: target.name,
        title: target.title ?? null,
        parent: {
          type: c.target.type,
          key: target.key ?? c.target.id,
          name: target.name,
        },
        version:
          c.engine === "feature" ? c.draft.version : (target.version ?? null),
        author: c.authorId
          ? {
              id: c.authorId,
              name: get({ type: "user", id: c.authorId })?.name ?? "",
            }
          : null,
        reviewers: reviewerEntries({
          asks: c.requestedReviewers,
          verdicts: c.verdicts,
          membersOf,
        }).map((e): InboxReviewer => {
          const ref: ReviewerRef =
            e.kind === "user"
              ? { type: "user", userId: e.userId }
              : reviewerRef(e.ask);
          return {
            ...ref,
            name: get(reviewerEntity(ref))?.name ?? "",
            state: e.state,
            previousState: e.kind === "ask" ? e.previousState : null,
          };
        }),
        reviewRequestedAt: c.reviewRequestedAt,
        lastActivityAt: new Date(c.lastActivityAt),
        environments: extra?.environments ?? [],
        commentCount: extra?.commentCount ?? 0,
      },
    ];
  });

  const counts = Object.fromEntries(
    inboxLanes.map((l) => [l, visible.filter((i) => i.lane === l).length]),
  );
  const inLane = lane ? visible.filter((i) => i.lane === lane) : visible;
  const found = q ? inLane.filter((i) => matchesInboxQuery(i, q)) : inLane;
  const page = sortAndPage(found, decodeInboxCursor(cursor), limit);
  const groups = group === "parent" ? groupByParent(page.items) : null;
  return { items: page.items, counts, groups, nextCursor: page.nextCursor };
}

// One feature query and one log query for the whole list, however long.
async function footprintsAndCounts(
  context: Context,
  candidates: Candidate[],
): Promise<Map<string, { environments: string[]; commentCount: number }>> {
  const out = new Map<
    string,
    { environments: string[]; commentCount: number }
  >();
  const featureDrafts = candidates.flatMap((c) =>
    c.engine === "feature" ? [c.draft] : [],
  );
  const [features, logs] = await Promise.all([
    getFeaturesByIds(context, [
      ...new Set(featureDrafts.map((d) => d.featureId)),
    ]),
    context.models.featureRevisionLogs.getReviewEntriesForRevisions(
      featureDrafts.map((d) => ({
        featureId: d.featureId,
        version: d.version,
      })),
    ),
  ]);
  const featureById = new Map(features.map((f) => [f.id, f]));
  const commentsByRef = new Map<string, number>();
  for (const log of logs) {
    if (!featureLogComment(log)) continue;
    const key = `${log.featureId}:${log.version}`;
    commentsByRef.set(key, (commentsByRef.get(key) ?? 0) + 1);
  }
  const orgEnvironments = getEnvironmentIdsFromOrg(context.org);

  for (const c of candidates) {
    const key = `${c.engine}:${c.ref}`;
    if (c.engine === "feature") {
      const feature = featureById.get(c.draft.featureId);
      out.set(key, {
        environments: feature
          ? featureDraftEnvironments(
              feature,
              c.draft,
              featurePublishEnvironmentIds(context.org, feature),
            )
          : [],
        commentCount: commentsByRef.get(c.ref) ?? 0,
      });
    } else {
      out.set(key, {
        environments: genericDraftEnvironments(
          c.draft.target.type,
          c.draft.target.snapshot,
          c.draft.target.proposedChanges,
          orgEnvironments,
        ),
        commentCount: revisionComments(c.draft).length,
      });
    }
  }
  return out;
}

export function groupByParent(items: InboxItem[]) {
  const groups = new Map<
    string,
    { parent: InboxItem["parent"]; refs: string[] }
  >();
  for (const item of items) {
    const key = item.parent
      ? `${item.parent.type}:${item.parent.key}`
      : `${item.engine}:${item.ref}`;
    const g = groups.get(key) ?? { parent: item.parent, refs: [] };
    g.refs.push(`${item.engine}:${item.ref}`);
    groups.set(key, g);
  }
  return [...groups.values()];
}
