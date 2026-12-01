import {
  isInReviewCycle,
  liveReviewers,
  reviewerEntries,
  reviewerKey,
  reviewerRef,
  type RevisionTargetType,
  reviewerState,
  ReviewerState,
  ReviewerVerdict,
  type PreviousVerdict,
  askFulfilled,
  teamMembersLookup,
  verdictsFromFeatureReviews,
  verdictsFromRevisionReviews,
} from "shared/enterprise";
import {
  NO_ENVIRONMENT_BINDING,
  type Permissions,
  teamsForMember,
} from "shared/permissions";
import {
  ANY_REVIEW_FOOTPRINT,
  featureReviewCandidateProjects,
} from "shared/util";
import type { FeatureInterface } from "shared/types/feature";
import type { OrganizationSettings } from "shared/types/organization";
import {
  eventUserPersonId,
  type NotificationEntity,
  type RequestedReviewer,
  type ReviewerRef,
} from "shared/validators";
import type { Context } from "back-end/src/models/BaseModel";
import {
  FeatureReviewInboxRow,
  getFeatureReviewInboxFootprints,
  getFeatureReviewInboxRows,
} from "back-end/src/models/FeatureRevisionModel";
import {
  getFeatureReadScopesByIds,
  getFeaturesByIds,
} from "back-end/src/models/FeatureModel";
import type { ReviewInboxRevisionRow } from "back-end/src/reviews/inboxRevisionRow";
import { hydrateRefs } from "back-end/src/notifications/hydrate";
import { refKey, reviewerEntity } from "back-end/src/notifications/entities";
import type { EntityRef, Hydrated } from "back-end/src/notifications/types";
import { featurePublishEnvironmentIds } from "back-end/src/services/featurePublishGates";
import { getEnvironmentIdsFromOrg } from "back-end/src/util/organization.util";
import { logger } from "back-end/src/util/logger";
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

// Many times what any organization has open. Past it the inbox still lists
// every request (a capped read would hide some, and a stable cap needs a sort
// of whole documents), and logs the organization.
const INBOX_CANDIDATES_EXPECTED = 5000;

export type ClassifyInput = {
  status: string;
  authorId: string | null;
  reviewers: RequestedReviewer[];
  verdicts: ReviewerVerdict[];
  me: string;
  myTeamIds: string[];
  membersOf: (teamId: string) => string[];
  // Whether I may review it. Counts only when no ask is live: such a request
  // is open to every reviewer, as /approval-requests listed it.
  canReview: boolean;
};

// Reviewer lanes win over author lanes; a team ask another member already
// answered is not mine.
export function classifyRow(input: ClassifyInput): InboxLane | null {
  const { status, authorId, verdicts, me, myTeamIds, membersOf } = input;
  const reviewers = liveReviewers(input.reviewers);
  const mine = verdicts.filter((v) => v.userId === me);
  const mineToAnswer = (r: RequestedReviewer) =>
    r.type === "user" ? r.userId === me : myTeamIds.includes(r.teamId);
  const open = (r: RequestedReviewer) => !askFulfilled(r, verdicts, membersOf);
  const asked =
    (!reviewers.length && input.canReview) ||
    reviewers.some((r) => mineToAnswer(r) && (r.type === "user" || open(r)));
  // Asked again after my verdict: the ask is open though I reviewed.
  const reasked = reviewers.some((r) => mineToAnswer(r) && open(r));

  if (isInReviewCycle(status) && authorId !== me) {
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

// The rule /approval-requests used for "Needs my review". It decides what is
// listed, not who may approve.
export function mayReviewUnasked(
  permissions: Pick<
    Permissions,
    "canReviewFeatureDrafts" | "canRevisionAction" | "canUpdateSDKConnection"
  >,
  row:
    | { engine: "feature"; projects: string[] }
    | { engine: "generic"; type: RevisionTargetType; projects: string[] },
): boolean {
  if (row.engine === "feature") {
    // The primary Project first, then any whose own review rule governs it.
    return permissions.canReviewFeatureDrafts(
      { project: row.projects[0] ?? "" },
      ANY_REVIEW_FOOTPRINT,
      row.projects.slice(1),
    );
  }
  if (row.type === "sdk-connection") {
    // The request names no environment; "" checks against any.
    const scope = { projects: row.projects, environment: "" };
    return permissions.canUpdateSDKConnection(scope, scope);
  }
  return permissions.canRevisionAction(
    row.type,
    "review",
    { projects: row.projects },
    NO_ENVIRONMENT_BINDING,
  );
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

type Candidate = Pick<
  InboxItem,
  "ref" | "target" | "status" | "reviewRequestedAt" | "lastActivityAt"
> & {
  authorId: string | null;
  requestedReviewers: RequestedReviewer[];
  verdicts: ReviewerVerdict[];
} & (
    | { engine: "feature"; draft: FeatureReviewInboxRow }
    | { engine: "generic"; draft: ReviewInboxRevisionRow }
  );

// A listed request: what decides its lane, visibility and order, and what a
// search reads. The rest loads for the page alone (inboxItems).
export type InboxRow = Candidate &
  Pick<InboxItem, "lane" | "name" | "title" | "author" | "version"> & {
    parent: NonNullable<InboxItem["parent"]>;
  };

type Sortable = Pick<InboxItem, "engine" | "ref" | "lastActivityAt">;

export type InboxCursor = { lastActivityAt: string; ref: string };

export function encodeInboxCursor(item: Sortable): string {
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

const sortKey = (i: Sortable) => `${i.engine}:${i.ref}`;

// Newest activity first; the key breaks ties, so the order is stable.
function compareInbox(a: Sortable, b: Sortable): number {
  return (
    b.lastActivityAt.getTime() - a.lastActivityAt.getTime() ||
    (sortKey(a) < sortKey(b) ? 1 : sortKey(a) > sortKey(b) ? -1 : 0)
  );
}

export function sortAndPage<T extends Sortable>(
  items: T[],
  cursor: InboxCursor | null,
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const sorted = [...items].sort(compareInbox);
  const start = cursor
    ? sorted.findIndex(
        (i) =>
          i.lastActivityAt.getTime() <
            new Date(cursor.lastActivityAt).getTime() ||
          (i.lastActivityAt.getTime() ===
            new Date(cursor.lastActivityAt).getTime() &&
            sortKey(i) < cursor.ref),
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

function featureCandidate(r: FeatureReviewInboxRow): Candidate {
  return {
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
  };
}

function genericCandidate(r: ReviewInboxRevisionRow): Candidate {
  return {
    engine: "generic",
    draft: r,
    ref: r.id,
    target: { type: r.target.type, id: r.target.id, revisionId: r.id },
    status: r.status,
    authorId: r.authorId ?? null,
    requestedReviewers: r.requestedReviewers,
    verdicts: verdictsFromRevisionReviews(r.reviews),
    reviewRequestedAt: r.reviewRequestedAt,
    lastActivityAt: r.lastActivityAt ?? r.dateUpdated,
  };
}

export type FeatureReadScope = Pick<
  FeatureInterface,
  "id" | "project" | "targetingProjects" | "targetingAllProjects"
>;

export type InboxViewer = {
  me: string;
  myTeamIds: string[];
  membersOf: (teamId: string) => string[];
  permissions: Parameters<typeof mayReviewUnasked>[0];
  settings?: OrganizationSettings;
};

// Lanes and read access for every candidate, from the lean rows and one cheap
// lookup per entity: the readable features' scopes, and each generic entity
// as the live entity reads (keyed by refKey).
export function listInboxRows(
  lean: {
    features: FeatureReviewInboxRow[];
    generic: ReviewInboxRevisionRow[];
  },
  lookups: {
    features: Map<string, FeatureReadScope>;
    entities: Map<string, Hydrated>;
  },
  viewer: InboxViewer,
): InboxRow[] {
  const candidates = [
    ...lean.features.map(featureCandidate),
    ...lean.generic.map(genericCandidate),
  ];
  return candidates.flatMap((c): InboxRow[] => {
    const unasked =
      isInReviewCycle(c.status) &&
      c.authorId !== viewer.me &&
      !liveReviewers(c.requestedReviewers).length;
    let name: string;
    let key: string;
    let canReview: boolean;
    if (c.engine === "feature") {
      const scope = lookups.features.get(c.draft.featureId);
      if (!scope) return [];
      name = c.draft.featureId;
      key = c.draft.featureId;
      canReview =
        unasked &&
        mayReviewUnasked(viewer.permissions, {
          engine: "feature",
          projects: featureReviewCandidateProjects(
            scope,
            viewer.settings,
            c.draft,
          ),
        });
    } else {
      const entity = lookups.entities.get(
        refKey({ type: c.draft.target.type, id: c.draft.target.id }),
      );
      if (!entity?.exists || !entity.canView) return [];
      name = entity.name;
      key = entity.key ?? c.draft.target.id;
      canReview =
        unasked &&
        mayReviewUnasked(viewer.permissions, {
          engine: "generic",
          type: c.draft.target.type,
          projects: c.draft.target.projects,
        });
    }
    const lane = classifyRow({
      status: c.status,
      authorId: c.authorId,
      reviewers: c.requestedReviewers,
      verdicts: c.verdicts,
      me: viewer.me,
      myTeamIds: viewer.myTeamIds,
      membersOf: viewer.membersOf,
      canReview,
    });
    if (!lane) return [];
    return [
      {
        ...c,
        lane,
        name,
        title: c.draft.title ?? null,
        parent: { type: c.target.type, key, name },
        version: c.draft.version ?? null,
        author: c.authorId ? { id: c.authorId, name: "" } : null,
      },
    ];
  });
}

async function loadInboxRows(
  context: Context,
  me: string,
): Promise<{ rows: InboxRow[]; membersOf: (teamId: string) => string[] }> {
  const myTeamIds = teamsForMember(me, context.org, context.teams ?? []).map(
    (t) => t.id,
  );
  const membersOf = teamMembersLookup(context.org);
  const keys = [
    reviewerKey({ type: "user", userId: me }),
    ...myTeamIds.map((teamId) => reviewerKey({ type: "team", teamId })),
  ];
  const [features, generic] = await Promise.all([
    getFeatureReviewInboxRows(context.org.id, keys, me),
    context.models.revisions.getReviewInboxRows(keys, me),
  ]);
  if (features.length + generic.length > INBOX_CANDIDATES_EXPECTED) {
    logger.warn(
      {
        organization: context.org.id,
        features: features.length,
        generic: generic.length,
      },
      "Review inbox read more candidates than expected",
    );
  }
  const [scopes, entities] = await Promise.all([
    getFeatureReadScopesByIds(context, [
      ...new Set(features.map((r) => r.featureId)),
    ]),
    hydrateRefs(
      context,
      generic.map((r) => ({ type: r.target.type, id: r.target.id })),
    ),
  ]);
  const rows = listInboxRows(
    { features, generic },
    { features: new Map(scopes.map((s) => [s.id, s])), entities },
    {
      me,
      myTeamIds,
      membersOf,
      permissions: context.permissions,
      settings: context.org.settings,
    },
  );
  return { rows, membersOf };
}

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

// From the whole list: a page or a search never sees less than everything.
export function selectInboxPage<
  T extends Sortable & Pick<InboxItem, "lane" | "name" | "title" | "author">,
>(
  items: T[],
  {
    lane,
    q,
    cursor,
    limit,
  }: {
    lane: InboxLane | null;
    q?: string;
    cursor: InboxCursor | null;
    limit: number;
  },
): {
  counts: Record<InboxLane, number>;
  items: T[];
  nextCursor: string | null;
} {
  const counts = Object.fromEntries(
    inboxLanes.map((l) => [l, items.filter((i) => i.lane === l).length]),
  ) as Record<InboxLane, number>;
  const inLane = lane ? items.filter((i) => i.lane === lane) : items;
  const found = q ? inLane.filter((i) => matchesInboxQuery(i, q)) : inLane;
  return { counts, ...sortAndPage(found, cursor, limit) };
}

const userRef = (id: string): EntityRef => ({ type: "user", id });

// A search matches author names, so it names the authors of the lane it reads.
async function withAuthorNames(
  context: Context,
  rows: InboxRow[],
  lane: InboxLane | null,
): Promise<InboxRow[]> {
  const people = await hydrateRefs(
    context,
    rows.flatMap((r) =>
      r.author && (!lane || r.lane === lane) ? [userRef(r.author.id)] : [],
    ),
  );
  return rows.map((r) =>
    r.author
      ? {
          ...r,
          author: {
            id: r.author.id,
            name: people.get(refKey(userRef(r.author.id)))?.name ?? "",
          },
        }
      : r,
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
  const { rows, membersOf } = await loadInboxRows(context, me);
  const page = selectInboxPage(
    q?.trim() ? await withAuthorNames(context, rows, lane) : rows,
    { lane, q, cursor: decodeInboxCursor(cursor), limit },
  );
  const items = await inboxItems(context, page.items, membersOf);
  const groups = group === "parent" ? groupByParent(items) : null;
  return {
    items,
    counts: page.counts,
    groups,
    nextCursor: page.nextCursor,
  };
}

export type InboxNeighbor = Pick<
  InboxItem,
  "engine" | "ref" | "parent" | "version"
>;

export type InboxPosition = {
  // In the whole inbox, every lane, newest first.
  index: number;
  total: number;
  lane: InboxLane;
  lastActivityAt: Date;
  previous: InboxNeighbor | null;
  next: InboxNeighbor | null;
};

export function inboxPosition(
  rows: (Sortable & Pick<InboxItem, "lane" | "parent" | "version">)[],
  engine: InboxItem["engine"],
  ref: string,
): InboxPosition | null {
  const sorted = [...rows].sort(compareInbox);
  const index = sorted.findIndex((r) => r.engine === engine && r.ref === ref);
  if (index < 0) return null;
  const neighbor = (r: (typeof sorted)[number] | undefined) =>
    r
      ? { engine: r.engine, ref: r.ref, parent: r.parent, version: r.version }
      : null;
  return {
    index,
    total: sorted.length,
    lane: sorted[index].lane,
    lastActivityAt: sorted[index].lastActivityAt,
    previous: neighbor(sorted[index - 1]),
    next: neighbor(sorted[index + 1]),
  };
}

// For the review page's previous and next arrows: the lanes and order of the
// whole inbox, with nothing loaded for any row.
export async function getInboxPosition(
  context: Context,
  { engine, ref }: { engine: InboxItem["engine"]; ref: string },
): Promise<InboxPosition | null> {
  const me = context.userId;
  if (!me) return null;
  const { rows } = await loadInboxRows(context, me);
  return inboxPosition(rows, engine, ref);
}

async function inboxItems(
  context: Context,
  page: InboxRow[],
  membersOf: (teamId: string) => string[],
): Promise<InboxItem[]> {
  const [people, extras] = await Promise.all([
    hydrateRefs(
      context,
      page.flatMap((r) => [
        ...liveReviewers(r.requestedReviewers).map(reviewerEntity),
        ...r.verdicts.map((v) => userRef(v.userId)),
        ...(r.author ? [userRef(r.author.id)] : []),
      ]),
    ),
    footprintsAndCounts(context, page),
  ]);
  return page.map((r) => {
    const extra = extras.get(`${r.engine}:${r.ref}`);
    return {
      engine: r.engine,
      ref: r.ref,
      target: r.target,
      lane: r.lane,
      status: r.status,
      name: r.name,
      title: r.title,
      parent: r.parent,
      version: r.version,
      author: r.author
        ? {
            id: r.author.id,
            name: people.get(refKey(userRef(r.author.id)))?.name ?? "",
          }
        : null,
      reviewers: reviewerEntries({
        asks: r.requestedReviewers,
        verdicts: r.verdicts,
        membersOf,
      }).map((e): InboxReviewer => {
        const ref: ReviewerRef =
          e.kind === "user"
            ? { type: "user", userId: e.userId }
            : reviewerRef(e.ask);
        return {
          ...ref,
          name: people.get(refKey(reviewerEntity(ref)))?.name ?? "",
          state: e.state,
          previousState: e.kind === "ask" ? e.previousState : null,
        };
      }),
      reviewRequestedAt: r.reviewRequestedAt,
      lastActivityAt: r.lastActivityAt,
      environments: extra?.environments ?? [],
      commentCount: extra?.commentCount ?? 0,
    };
  });
}

// One query per collection for the page, however many rows it shows.
async function footprintsAndCounts(
  context: Context,
  page: InboxRow[],
): Promise<Map<string, { environments: string[]; commentCount: number }>> {
  const out = new Map<
    string,
    { environments: string[]; commentCount: number }
  >();
  const pairs = page.flatMap((r) =>
    r.engine === "feature"
      ? [{ featureId: r.draft.featureId, version: r.draft.version }]
      : [],
  );
  const [drafts, logs, features, revisions] = await Promise.all([
    getFeatureReviewInboxFootprints(context.org.id, pairs),
    context.models.featureRevisionLogs.getReviewEntriesForRevisions(pairs),
    getFeaturesByIds(context, [...new Set(pairs.map((p) => p.featureId))]),
    context.models.revisions.getInboxPageRevisions(
      page.flatMap((r) => (r.engine === "generic" ? [r.draft.id] : [])),
    ),
  ]);
  const draftByRef = new Map(
    drafts.map((d) => [`${d.featureId}:${d.version}`, d]),
  );
  const featureById = new Map(features.map((f) => [f.id, f]));
  const revisionById = new Map(revisions.map((r) => [r.id, r]));
  const commentsByRef = new Map<string, number>();
  for (const log of logs) {
    if (!featureLogComment(log)) continue;
    const key = `${log.featureId}:${log.version}`;
    commentsByRef.set(key, (commentsByRef.get(key) ?? 0) + 1);
  }
  const orgEnvironments = getEnvironmentIdsFromOrg(context.org);

  for (const r of page) {
    const key = `${r.engine}:${r.ref}`;
    if (r.engine === "feature") {
      const feature = featureById.get(r.draft.featureId);
      const draft = draftByRef.get(r.ref);
      out.set(key, {
        environments:
          feature && draft
            ? featureDraftEnvironments(
                feature,
                draft,
                featurePublishEnvironmentIds(context.org, feature),
              )
            : [],
        commentCount: commentsByRef.get(r.ref) ?? 0,
      });
    } else {
      const revision = revisionById.get(r.draft.id);
      out.set(key, {
        environments: revision
          ? genericDraftEnvironments(
              revision.target.type,
              revision.target.snapshot,
              revision.target.proposedChanges,
              orgEnvironments,
            )
          : [],
        commentCount: revision ? revisionComments(revision).length : 0,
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
