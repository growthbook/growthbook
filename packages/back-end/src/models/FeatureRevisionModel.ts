import mongoose from "mongoose";
import { z } from "zod";
import uniqid from "uniqid";
import omit from "lodash/omit";
import isEqual from "lodash/isEqual";
import { withStagedTargeting } from "shared/permissions";
import {
  checkIfRevisionNeedsReview,
  featureMetadataEnvelope,
  fillRevisionFromFeature,
  getApplicableEnvIds,
  getExperimentIdsFromRules,
  getRevisionReviewRequirement,
  isRevisionEditLockedBySchedule,
  liveRevisionFromFeature,
  MergeResultChanges,
  rebasedRevisionChanges,
  REBASED_REVISION_FIELDS,
} from "shared/util";
import {
  FeatureInterface,
  FeatureRule,
  V1FeatureRule,
  V1FeatureRevisionInterface,
} from "shared/types/feature";
import {
  FeatureRevisionInterface,
  RevisionLog,
  RevisionChanges,
} from "shared/types/feature-revision";
import { EventUser, EventUserLoggedIn } from "shared/types/events/event-types";
import {
  REVIEW_CYCLE_STATUSES,
  isSameReviewCycle,
  reviewCycleOf,
  reviewCycleSupersededMessage,
  statusFromStandingVerdicts,
  withReviewerKeys,
} from "shared/enterprise";
import { Environment, OrganizationInterface } from "shared/types/organization";
import {
  MinimalFeatureRevisionInterface,
  ActiveDraftStatus,
  ACTIVE_DRAFT_STATUSES,
  RevisionMetadata,
  RevisionRampAction,
  RevisionReview,
  RequestedReviewer,
  requestedReviewerSchema,
  ReviewAnchor,
  eventUserIdentity,
  eventUserPersonId,
} from "shared/validators";
import { isResolvedChangeRequest } from "back-end/src/models/featureRevisionLogValue";
import {
  assertAnchorFor,
  assertReaction,
} from "back-end/src/notifications/anchors";
import { assertFeatureSavedGroupScope } from "back-end/src/services/savedGroupProjectScope";
import { editDisarmsFeatureDraft } from "back-end/src/services/confirmations";
import {
  featureForSavedGroupValidation,
  Feature as SavedGroupScopeFeature,
} from "back-end/src/util/savedGroupProjectScope.util";
import { ConflictError } from "back-end/src/util/errors";
import {
  getFeatureRevisionValueUpdatesForPublish,
  normalizeFeatureJSONValues,
} from "back-end/src/util/featureValues";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import {
  ensureUniqueRuleIds,
  flattenV1ToV2Rules,
  isPlausibleFeatureRule,
  isV2RevisionRules,
  narrowRuleToApplicableEnvs,
  V1RulesByEnv,
} from "back-end/src/util/flattenRules";
import {
  normalizeJsonSchemaDef,
  pinLegacyRolloutSeeds,
  upgradeFeatureRule,
} from "back-end/src/util/migrations";
import {
  applyEnvironmentInheritance,
  buildInheritedChildrenByAncestor,
  expandRuleEnvsForInheritance,
} from "back-end/src/util/features";
import { getEnvironments } from "back-end/src/util/organization.util";
import { logger } from "back-end/src/util/logger";
import { syncFeatureExperimentLinkages } from "back-end/src/util/featureExperimentSync";
import {
  referencesAnyContextualBandit,
  syncFeatureContextualBanditLinkages,
} from "back-end/src/util/featureContextualBanditSync";
import {
  createWithVersionRetry,
  isDuplicateKeyError,
  isDuplicateKeyErrorForIndex,
} from "back-end/src/util/mongo.util";
import { runValidateFeatureRevisionHooks } from "back-end/src/enterprise/sandbox/sandbox-eval";
import { runCasLoop } from "./casLoop";
import {
  migrateRampScheduleEndCondition,
  migrateRampStepTriggers,
} from "./RampScheduleModel";

export type ReviewSubmittedType = "Comment" | "Approved" | "Requested Changes";

/** Shared prefix for every feature revision id (minted and legacy-tuple). */
export const FEATURE_REVISION_ID_PREFIX = "frev_";

/**
 * Whether an id is a feature revision id (vs a generic `rev_…` revision id) —
 * the shape check the REST publish handler uses to route to the right model.
 */
export function isFeatureRevisionId(id: string): boolean {
  return id.startsWith(FEATURE_REVISION_ID_PREFIX);
}

// Read-time migration: old docs stored contributors as EventUser objects;
// new docs store plain user-ID strings. Normalize to string[] so callers
// always see the current schema.
function migrateContributors(raw: unknown[] | undefined): string[] | undefined {
  if (!raw?.length) return raw as undefined;

  const ids = new Set<string>();
  for (const entry of raw) {
    if (entry == null) continue;
    if (typeof entry === "string") {
      if (entry) ids.add(entry);
    } else if (typeof entry === "object" && "id" in entry) {
      const id = (entry as { id?: string }).id;
      if (id) ids.add(id);
    }
  }
  return ids.size > 0 ? [...ids] : undefined;
}

const featureRevisionSchema = new mongoose.Schema({
  // Minted (`frev_<uniqid>`) and stored at creation for new docs. Legacy docs
  // instead expose a computed tuple form (`frev_<version>_<featureId>`, see
  // featureRevisionId), persisted opportunistically on publish writes —
  // deterministic, so their identity never changes as it materializes. The
  // two shapes cannot collide (uniqid suffixes contain no underscores).
  id: String,
  organization: String,
  featureId: String,
  createdBy: {},
  version: Number,
  baseVersion: Number,
  // Live feature version captured when this revision was approved; used to
  // detect approvals that have gone stale due to subsequent publishes.
  approvedBaseVersion: Number,
  // Version this revision reverts to.
  revertedFrom: Number,
  dateCreated: Date,
  dateUpdated: Date,
  datePublished: Date,
  publishedBy: {},
  comment: String,
  title: String,
  revertedFromVersion: Number,
  defaultValue: String,
  rules: {},
  // Only present when explicitly changed, except `metadata`, which
  // prepareFeatureRevision always writes as a complete snapshot.
  environmentsEnabled: {},
  prerequisites: [{}],
  archived: Boolean,
  metadata: {},
  holdout: {},
  rampActions: [{}],
  experimentActions: [{}],
  // No default: absent (legacy, unrecorded) must stay distinct from empty.
  rampAttachments: {
    type: [{ _id: false, rampScheduleId: String, ruleId: String }],
    default: undefined,
  },
  // Users who have made edits to this draft beyond the original author.
  contributors: [{}],
  editorKeys: [String],
  // Active reviewer verdicts for the current review cycle. Maintained by the
  // review lifecycle mutations; cleared when a new review cycle starts.
  reviews: [
    {
      _id: false,
      userId: String,
      user: {},
      status: String,
      timestamp: Date,
    },
  ],
  status: String,
  requiresReview: Boolean,
  // Declared here as well as in the validator: this schema is explicit, so
  // Mongoose strips undeclared paths from both `$set` and the FILTER — an
  // omitted field silently stops guarding.
  reviewCycle: Number,
  autoPublishOnApproval: Boolean,
  autoPublishEnabledBy: String,
  scheduledPublishAt: Date,
  scheduledPublishLockEdits: Boolean,
  scheduledPublishLockOthers: Boolean,
  scheduledPublishBypassApproval: Boolean,
  scheduledPublishAttempts: Number,
  scheduledPublishLastError: String,
  scheduledPublishNextAttemptAt: Date,
  scheduledPublishGaveUpAt: Date,
  // Who was asked to review. Removed asks stay with dateRemoved as history.
  // Same union as the generic engine (requestedReviewerSchema), zod-parsed
  // before every write. `type: { type: String }` so mongoose reads a field.
  requestedReviewers: {
    type: [
      {
        _id: false,
        type: { type: String, enum: ["user", "team"] },
        userId: String,
        teamId: String,
        requestedByUserId: String,
        dateRequested: Date,
        dateRemoved: Date,
        dateAnswered: Date,
      },
    ],
    default: undefined,
  },
  // Derived by withReviewerKeys: live asks as "user:<id>" / "team:<id>".
  reviewerKeys: { type: [String], default: undefined },
  reviewRequestedAt: Date,
  lastActivityAt: Date,
  log: [
    {
      _id: false,
      user: {},
      timestamp: Date,
      action: String,
      subject: String,
      value: String,
    },
  ],
});

// Named so we can recognize its duplicate-key errors and translate them.
const PUBLISH_LOCK_OTHERS_INDEX = "uniqueArmedPublishLockOthers";

featureRevisionSchema.index(
  { organization: 1, featureId: 1, version: 1 },
  { unique: true },
);
// Non-unique + partial (id-bearing docs only): a lookup-speed index for the
// by-id resolver. Nothing relies on the DB enforcing id-uniqueness — minted
// ids come from uniqid and the real identity guarantee is the (organization,
// featureId, version) triplet above. A unique index would risk a build-time
// collision on legacy `id: null` docs and is heavier to build, for a guard
// uniqid makes moot. Legacy docs (no stored id) resolve via the tuple decode.
featureRevisionSchema.index(
  { organization: 1, id: 1 },
  { partialFilterExpression: { id: { $exists: true } } },
);
// Org-wide revision lists filter by status and sort by version.
featureRevisionSchema.index({ organization: 1, status: 1, version: 1 });
// Review inbox: "me or my teams" across open drafts. Multikey over a short array.
featureRevisionSchema.index({
  organization: 1,
  reviewerKeys: 1,
  status: 1,
});
featureRevisionSchema.index({
  organization: 1,
  status: 1,
  reviewRequestedAt: 1,
});
// Sparse: only scheduled revisions carry scheduledPublishAt, so the cross-org
// due-poller scans a tiny set.
featureRevisionSchema.index({ scheduledPublishAt: 1 }, { sparse: true });
// At most one armed "lock other drafts" schedule per feature — the atomic
// backstop for assertNoConflictingPublishLock against concurrent arming. Partial
// so canceling/publishing (which unsets the fields) drops the doc automatically.
featureRevisionSchema.index(
  { organization: 1, featureId: 1 },
  {
    name: PUBLISH_LOCK_OTHERS_INDEX,
    unique: true,
    partialFilterExpression: {
      autoPublishOnApproval: true,
      scheduledPublishLockOthers: true,
    },
  },
);

type FeatureRevisionDocument = mongoose.Document & FeatureRevisionInterface;

// Mint a fresh id for new docs at creation (bulk writes like insertMany skip
// save middleware — those docs are legacy-shaped and the computed tuple id
// covers them).
featureRevisionSchema.pre("save", function () {
  if (!this.id) this.id = uniqid(FEATURE_REVISION_ID_PREFIX);
});

const FeatureRevisionModel = mongoose.model<FeatureRevisionInterface>(
  "FeatureRevision",
  featureRevisionSchema,
);

// After autoIndex runs, drop the old {organization, status} index once its {organization, status, version} replacement exists.
FeatureRevisionModel.on("index", async () => {
  try {
    const names = (await FeatureRevisionModel.collection.indexes()).map(
      (i) => i.name,
    );
    if (
      names.includes("organization_1_status_1_version_1") &&
      names.includes("organization_1_status_1")
    ) {
      await FeatureRevisionModel.collection.dropIndex(
        "organization_1_status_1",
      );
    }
  } catch (e) {
    logger.error(e, "Failed to drop redundant featurerevisions index");
  }
});

// Project + env-settings the revision interface needs from the parent feature
// to apply env applicability filtering and rule-env inheritance expansion.
export type RevisionFeatureContext = Pick<
  FeatureInterface,
  | "project"
  | "environmentSettings"
  | "targetingProjects"
  | "targetingAllProjects"
>;

/**
 * Pure JIT migration from a raw revision doc to a v2 `FeatureRevisionInterface`.
 * v1 `Record<env, FeatureRule[]>` is flattened via `flattenV1ToV2Rules`;
 * already-v2 arrays are filtered against the same `applicableEnvs` and
 * expanded for env inheritance so a rule scoped to a parent env also surfaces
 * in inheriting children.
 *
 * Callers should pass the parent `feature` (project + environmentSettings).
 * `undefined` is allowed for legacy paths but disables both the project
 * applicability filter and the inheritance expansion.
 */
export function buildFeatureRevisionInterface(
  raw: FeatureRevisionInterface,
  context: ReqContext | ApiReqContext,
  feature?: RevisionFeatureContext,
): FeatureRevisionInterface {
  const revision = { ...raw };

  // Computed identity — a pure projection of the immutable natural key, so
  // every revision has it regardless of what's on disk.
  if (!revision.id) {
    revision.id = featureRevisionId(revision.featureId, revision.version);
  }

  // These fields are new, so backfill them for old revisions
  if (revision.publishedBy && !revision.publishedBy.type) {
    (revision.publishedBy as EventUserLoggedIn).type = "dashboard";
  }
  if (!revision.status) revision.status = "published";
  if (!revision.createdBy)
    revision.createdBy = revision.publishedBy || {
      type: "dashboard",
      email: "",
      id: "",
      name: "",
    };
  if (!revision.baseVersion) revision.baseVersion = revision.version - 1;
  if (!revision.dateUpdated) revision.dateUpdated = revision.dateCreated;
  if (!revision.datePublished) {
    revision.datePublished =
      (revision as FeatureRevisionInterface & { revisionDate?: Date })
        .revisionDate || revision.dateCreated;
  }

  const orgEnvs = getEnvironments(context.org);
  // What the live flag or this revision's staged targeting reaches, so a rule
  // in an environment only one of them brings in isn't scrubbed: narrowing it
  // here would publish as an edit nobody made.
  const applicableEnvs = [
    ...new Set([
      ...getApplicableEnvIds(orgEnvs, feature),
      ...(feature
        ? getApplicableEnvIds(
            orgEnvs,
            withStagedTargeting(feature, revision.metadata),
          )
        : []),
    ]),
  ];
  const applicableSet = new Set(applicableEnvs);
  // Mirrors `migrateRawFeatureToV2`'s v2 inheritance gating: a child env with
  // an explicit `environmentSettings` entry is treated as customized and does
  // NOT inherit rules from its ancestor.
  const childrenByAncestor = buildInheritedChildrenByAncestor(
    orgEnvs,
    feature?.environmentSettings || {},
  );
  const rawRules = revision.rules as unknown;

  if (isV2RevisionRules(rawRules)) {
    // v2 pass-through. `upgradeFeatureRule` heals pre-coverage experiment
    // rules; inheritance expansion adds any parent->child env propagation
    // missed at write time; `narrowRuleToApplicableEnvs` strips
    // non-applicable envs and collapses fully-orphaned rules to the no-env
    // pending state instead of dropping them. The `isPlausibleFeatureRule`
    // filter drops sparse `null`/`undefined` array entries so a single
    // corrupt slot can't abort the entire migration.
    revision.rules = rawRules
      .filter(isPlausibleFeatureRule)
      .map((r) => upgradeFeatureRule(r))
      .map((r) => expandRuleEnvsForInheritance(r, childrenByAncestor))
      .map((r) => narrowRuleToApplicableEnvs(r, applicableSet));
  } else {
    // v1 legacy `Record<env, FeatureRule[]>`. Inheritance must run BEFORE
    // flattening so a sparse child env still surfaces its parent's rules
    // (mirrors `migrateRawFeatureToV2`'s v1 path).
    const v1Record =
      (rawRules as V1FeatureRevisionInterface["rules"] | undefined) || {};
    const inheritedRecord = applyEnvironmentInheritance(orgEnvs, v1Record);
    const upgraded: V1RulesByEnv = {};
    for (const [envId, envRules] of Object.entries(inheritedRecord)) {
      upgraded[envId] = (envRules || [])
        .filter(isPlausibleFeatureRule)
        .map((r) => upgradeFeatureRule(r as FeatureRule) as V1FeatureRule);
    }
    revision.rules = flattenV1ToV2Rules(upgraded, {
      envOrder: orgEnvs.map((e) => e.id),
      applicableEnvs,
    });
  }

  // Pin legacy seedless rollout rules to the feature id — see migrations.ts.
  revision.rules = pinLegacyRolloutSeeds(
    revision.rules as FeatureRule[],
    revision.featureId,
  );

  // JIT migration: normalize legacy ramp action shapes on read:
  //   - endCondition → cutoffDate
  //   - steps[].trigger discriminated union → steps[].interval + holdConditions
  // Old DB documents may still hold these legacy shapes even though the schema
  // no longer defines them — cast through `unknown` so the migration can read.
  if (revision.rampActions?.length) {
    revision.rampActions = revision.rampActions.map((action) => {
      if (action.mode !== "create") return action;
      const endCondMigrated = migrateRampScheduleEndCondition(
        action as unknown as Parameters<
          typeof migrateRampScheduleEndCondition
        >[0],
      );
      const triggersMigrated = migrateRampStepTriggers(
        endCondMigrated as unknown as Parameters<
          typeof migrateRampStepTriggers
        >[0],
      );
      return triggersMigrated as unknown as typeof action;
    });
  }

  // JIT migration: give the metadata snapshot the same `jsonSchema` spelling
  // `migrateRawFeatureToV2` gives the feature, so an untouched schema doesn't
  // read as an edit when the two are diffed. Cloned rather than mutated —
  // `revision` is only a shallow copy of the raw doc.
  if (revision.metadata?.jsonSchema) {
    revision.metadata = {
      ...revision.metadata,
      jsonSchema: normalizeJsonSchemaDef(revision.metadata.jsonSchema),
    };
  }

  revision.contributors = migrateContributors(
    revision.contributors as unknown as unknown[],
  );

  return revision;
}

/**
 * The LEGACY-doc revision id: a deterministic projection of the immutable
 * natural key (version-first so parsing is unambiguous even though feature
 * ids may contain underscores). Remains valid forever for old docs and
 * resolves by decoding back onto the (organization, featureId, version) index.
 */
export function featureRevisionId(featureId: string, version: number): string {
  return `${FEATURE_REVISION_ID_PREFIX}${version}_${featureId}`;
}

/**
 * Decode a tuple-shaped (legacy) feature revision id; null when the shape
 * doesn't match — including for minted `frev_<uniqid>` ids, whose suffixes
 * contain no underscores and therefore never parse as tuples. Resolve those
 * via findFeatureRevisionCoordinatesByRevisionId instead.
 */
export function parseFeatureRevisionId(
  id: string,
): { featureId: string; version: number } | null {
  const match = id.match(/^frev_(\d+)_(.+)$/);
  if (!match) return null;
  return { featureId: match[2], version: parseInt(match[1], 10) };
}

/** Resolve a stored (minted) revision id to its lookup coordinates. */
export async function findFeatureRevisionCoordinatesByRevisionId(
  organization: string,
  revisionId: string,
): Promise<{ featureId: string; version: number } | null> {
  const doc = await FeatureRevisionModel.findOne(
    { organization, id: revisionId },
    { featureId: 1, version: 1 },
  ).lean();
  return doc ? { featureId: doc.featureId, version: doc.version } : null;
}

// Mongoose wrapper over `buildFeatureRevisionInterface`.
function toInterface(
  doc: FeatureRevisionDocument,
  context: ReqContext | ApiReqContext,
  feature: RevisionFeatureContext | undefined,
): FeatureRevisionInterface {
  const revision = omit(doc.toJSON<FeatureRevisionDocument>(), ["__v", "_id"]);
  return buildFeatureRevisionInterface(revision, context, feature);
}

// Convenience for call sites that already have the parent feature in scope.
export function revisionToInterfaceWithFeature(
  doc: FeatureRevisionDocument,
  context: ReqContext | ApiReqContext,
  feature: RevisionFeatureContext,
): FeatureRevisionInterface {
  return toInterface(doc, context, feature);
}

// Matches who created a revision: a member directly or through an org key that
// assumed their role, or for `author` an org key acting as itself; and for
// `involvedUserId` anyone who contributed.
function revisionPersonFilter({
  author,
  involvedUserId,
}: {
  author?: string;
  involvedUserId?: string;
}): Record<string, unknown> {
  const createdBy = (id: string) => [
    { "createdBy.id": id },
    { "createdBy.requestedBy.id": id, "createdBy.assumedRole": true },
  ];
  const clauses: Record<string, unknown>[] = [];
  if (author) {
    clauses.push({
      $or: [
        ...createdBy(author),
        {
          "createdBy.apiKey": author,
          "createdBy.id": { $in: [null, ""] },
          "createdBy.assumedRole": { $ne: true },
        },
      ],
    });
  }
  if (involvedUserId) {
    clauses.push({
      $or: [
        ...createdBy(involvedUserId),
        { contributors: involvedUserId },
        { "contributors.id": involvedUserId },
      ],
    });
  }
  return clauses.length ? { $and: clauses } : {};
}

export async function countDocuments(
  organization: string,
  {
    featureId,
    featureIds,
    status,
    author,
    involvedUserId,
  }: {
    featureId?: string;
    featureIds?: string[];
    status?: string | string[];
    author?: string;
    involvedUserId?: string;
  } = {},
): Promise<number> {
  const filter: Record<string, unknown> = { organization };
  if (featureId) filter.featureId = featureId;
  else if (featureIds) filter.featureId = { $in: featureIds };
  if (status) {
    filter.status = Array.isArray(status) ? { $in: status } : status;
  }
  Object.assign(filter, revisionPersonFilter({ author, involvedUserId }));
  return FeatureRevisionModel.countDocuments(filter);
}

type LinkageRevisionSummary = Pick<
  FeatureRevisionInterface,
  "version" | "rules"
>;

/** Returns only the revisions that syncFeatureExperimentLinkages/
 * syncFeatureContextualBanditLinkages need — open drafts, plus the single
 * latest published revision — pre-split so callers don't have to re-derive
 * the distinction themselves. A draft cut from an older revision carries that
 * base, to tell its own edits from what live changed since. Other superseded
 * published revisions are irrelevant to linkage syncing. */
export async function getLinkageSyncRevisionSummaries(
  organization: string,
  featureId: string,
): Promise<{
  openDrafts: (LinkageRevisionSummary & { base?: LinkageRevisionSummary })[];
  liveRevision: LinkageRevisionSummary | null;
}> {
  const [openDraftDocs, liveDoc] = await Promise.all([
    FeatureRevisionModel.find({
      organization,
      featureId,
      status: { $in: ACTIVE_DRAFT_STATUSES },
    }).select("version rules baseVersion"),
    FeatureRevisionModel.findOne({
      organization,
      featureId,
      status: "published",
    })
      .sort({ version: -1 })
      .select("version rules"),
  ]);
  const staleBaseVersions = [
    ...new Set(
      openDraftDocs
        .map((d) => d.baseVersion)
        .filter((v) => v !== liveDoc?.version),
    ),
  ];
  const baseDocs = staleBaseVersions.length
    ? await FeatureRevisionModel.find({
        organization,
        featureId,
        version: { $in: staleBaseVersions },
      }).select("version rules")
    : [];
  const basesByVersion = new Map(baseDocs.map((d) => [d.version, d]));
  const summarize = (d: LinkageRevisionSummary): LinkageRevisionSummary => ({
    version: d.version,
    rules: d.rules,
  });
  return {
    openDrafts: openDraftDocs.map((d) => {
      const base = basesByVersion.get(d.baseVersion);
      return { ...summarize(d), ...(base && { base: summarize(base) }) };
    }),
    liveRevision: liveDoc ? summarize(liveDoc) : null,
  };
}

// Re-syncs both linkage projections after a draft-only write, awaiting each one
// a rule of its kind touches so a start right after sees it.
async function syncLinkagesAfterDraftWrite(
  context: ReqContext | ApiReqContext,
  revision: Pick<FeatureRevisionInterface, "organization" | "featureId">,
  ruleSets: unknown[],
  label: string,
): Promise<void> {
  const summaries = getLinkageSyncRevisionSummaries(
    revision.organization,
    revision.featureId,
  );

  const experimentSync = summaries
    .then(({ openDrafts, liveRevision }) =>
      syncFeatureExperimentLinkages(
        context,
        revision.featureId,
        openDrafts,
        liveRevision,
      ),
    )
    .catch((e) => {
      logger.error(e, `experiment linkage sync failed in ${label}`);
    });
  if (ruleSets.some((rules) => getExperimentIdsFromRules(rules).length > 0)) {
    await experimentSync;
  }

  if (!ruleSets.some(referencesAnyContextualBandit)) return;

  try {
    const { openDrafts, liveRevision } = await summaries;
    await syncFeatureContextualBanditLinkages(
      context,
      revision.featureId,
      openDrafts,
      liveRevision,
    );
  } catch (e) {
    logger.error(e, `contextual bandit linkage sync failed in ${label}`);
  }
}

const MINIMAL_REVISIONS_LIMIT = 200;

export async function getMinimalRevisions(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureId: string,
): Promise<MinimalFeatureRevisionInterface[]> {
  const fields =
    "version baseVersion datePublished dateUpdated createdBy status comment title contributors autoPublishOnApproval scheduledPublishAt scheduledPublishLockEdits scheduledPublishLockOthers scheduledPublishBypassApproval requestedReviewers reviewRequestedAt lastActivityAt";
  const recent: FeatureRevisionDocument[] = await FeatureRevisionModel.find({
    organization,
    featureId,
  })
    .select(fields)
    .sort({ version: -1 })
    .limit(MINIMAL_REVISIONS_LIMIT);
  // Open drafts older than that window are listed too: the flag page counts
  // and offers drafts from this list rather than loading them all in full.
  const oldest = recent[recent.length - 1]?.version;
  const olderOpenDrafts: FeatureRevisionDocument[] =
    recent.length === MINIMAL_REVISIONS_LIMIT && oldest !== undefined
      ? await FeatureRevisionModel.find({
          organization,
          featureId,
          status: { $in: ACTIVE_DRAFT_STATUSES },
          version: { $lt: oldest },
        })
          .select(fields)
          .sort({ version: -1 })
      : [];
  const docs = [...recent, ...olderOpenDrafts];

  return docs.map((m) => ({
    version: m.version,
    ...(typeof m.baseVersion === "number"
      ? { baseVersion: m.baseVersion }
      : {}),
    datePublished: m.datePublished,
    dateUpdated: m.dateUpdated,
    createdBy: m.createdBy,
    status: m.status,
    comment: m.comment || "",
    ...(m.title ? { title: m.title } : {}),
    ...(m.contributors?.length
      ? {
          contributors: migrateContributors(
            m.contributors as unknown as unknown[],
          ),
        }
      : {}),
    ...(m.autoPublishOnApproval
      ? { autoPublishOnApproval: m.autoPublishOnApproval }
      : {}),
    ...(m.scheduledPublishAt
      ? { scheduledPublishAt: m.scheduledPublishAt }
      : {}),
    ...(m.scheduledPublishLockEdits
      ? { scheduledPublishLockEdits: m.scheduledPublishLockEdits }
      : {}),
    ...(m.scheduledPublishLockOthers
      ? { scheduledPublishLockOthers: m.scheduledPublishLockOthers }
      : {}),
    ...(m.scheduledPublishBypassApproval
      ? { scheduledPublishBypassApproval: m.scheduledPublishBypassApproval }
      : {}),
    ...(m.requestedReviewers?.length
      ? { requestedReviewers: m.requestedReviewers }
      : {}),
    ...(m.reviewRequestedAt ? { reviewRequestedAt: m.reviewRequestedAt } : {}),
    ...(m.lastActivityAt ? { lastActivityAt: m.lastActivityAt } : {}),
  }));
}

/**
 * Full revisions for the flag page: the given versions (live, the one the page
 * opens on, a requested one) and the bases those need for a merge or diff.
 * Everything else is only in getMinimalRevisions, and the page loads it when
 * needed: shipping every open draft in full made this response grow with
 * drafts × value size.
 */
export async function getFeaturePageRevisions(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureId: string,
  feature: RevisionFeatureContext | undefined,
  versions: number[],
): Promise<FeatureRevisionInterface[]> {
  const docs: FeatureRevisionDocument[] = [];
  const findMissing = async (wanted: number[]) => {
    const missing = [...new Set(wanted)].filter(
      (v) => v > 0 && !docs.some((d) => d.version === v),
    );
    if (!missing.length) return;
    docs.push(
      ...(await FeatureRevisionModel.find({
        organization,
        featureId,
        version: { $in: missing },
      }).select("-log")),
    );
  };

  await findMissing(versions);
  await findMissing(
    docs
      .map((d) => d.baseVersion)
      .filter((v): v is number => typeof v === "number"),
  );

  return docs.map((m) => toInterface(m, context, feature));
}

// Just the rules of the feature's open drafts, minus the given versions, so the
// flag page can link every draft's experiments without loading them in full.
export async function getOpenDraftRules(
  organization: string,
  featureId: string,
  excludeVersions: number[],
): Promise<unknown[]> {
  const docs = await FeatureRevisionModel.find(
    {
      organization,
      featureId,
      status: { $in: ACTIVE_DRAFT_STATUSES },
      version: { $nin: excludeVersions },
    },
    { rules: 1, _id: 0 },
  ).lean();
  return docs.map((d) => d.rules);
}

export async function getActiveDraftVersions(
  organization: string,
  featureId: string,
): Promise<number[]> {
  const docs = await FeatureRevisionModel.find(
    { organization, featureId, status: { $in: ACTIVE_DRAFT_STATUSES } },
    { version: 1, _id: 0 },
  )
    .sort({ version: 1 })
    .lean();
  return docs.map((d) => d.version);
}

export async function hasDraft(
  organization: string,
  feature: FeatureInterface,
  excludeVersions: number[] = [],
): Promise<boolean> {
  const doc = await FeatureRevisionModel.findOne({
    organization,
    featureId: feature.id,
    status: "draft",
    version: { $nin: excludeVersions },
  }).select("_id");

  return doc ? true : false;
}

/**
 * Returns the most recent active draft revision for a feature, or null if none exists.
 * Used to bundle new gated changes into an existing draft rather than creating a new one.
 */
export async function getActiveDraft(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
): Promise<FeatureRevisionInterface | null> {
  const doc = await FeatureRevisionModel.findOne({
    organization: feature.organization,
    featureId: feature.id,
    status: { $in: ACTIVE_DRAFT_STATUSES },
  })
    .select("-log")
    .sort({ version: -1 });

  return doc ? toInterface(doc, context, feature) : null;
}

export async function getFeatureRevisionsByStatus({
  context,
  organization,
  featureId,
  featureIds,
  feature,
  featuresByFeatureId,
  status,
  author,
  involvedUserId,
  limit = 10,
  offset = 0,
  sort = "desc",
  skipPagination = false,
}: {
  context: ReqContext | ApiReqContext;
  organization: string;
  featureId?: string;
  featureIds?: string[];
  // Parent feature when querying by `featureId`. Required when using
  // `featureId`; otherwise pass `featuresByFeatureId` for multi-feature
  // queries so each revision is filtered against its own feature.
  feature?: RevisionFeatureContext;
  featuresByFeatureId?: Record<string, RevisionFeatureContext | undefined>;
  status?: string | string[];
  author?: string;
  involvedUserId?: string;
  limit?: number;
  offset?: number;
  sort?: "asc" | "desc";
  skipPagination?: boolean;
}): Promise<FeatureRevisionInterface[]> {
  const filter: Record<string, unknown> = { organization };
  if (featureId) filter.featureId = featureId;
  else if (featureIds) filter.featureId = { $in: featureIds };
  if (status) {
    filter.status = Array.isArray(status) ? { $in: status } : status;
  }
  Object.assign(filter, revisionPersonFilter({ author, involvedUserId }));
  let query = FeatureRevisionModel.find(filter)
    .select("-log") // Remove the log when fetching all revisions since it can be large to send over the network
    .sort({ version: sort === "desc" ? -1 : 1 });
  if (!skipPagination) {
    query = query.skip(offset).limit(limit);
  }
  const docs = await query;
  return docs.map((m) => {
    const f = featuresByFeatureId ? featuresByFeatureId[m.featureId] : feature;
    return toInterface(m, context, f);
  });
}

// Returns the most recently updated active draft for a feature, or null.
export async function getLatestActiveDraftForFeature(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureId: string,
  feature: RevisionFeatureContext | undefined,
  {
    involvedUserId,
    status,
    author,
  }: {
    involvedUserId?: string;
    status?: string | string[];
    author?: string;
  } = {},
): Promise<FeatureRevisionInterface | null> {
  const filter: Record<string, unknown> = {
    organization,
    featureId,
    status: status
      ? Array.isArray(status)
        ? { $in: status }
        : status
      : { $in: ACTIVE_DRAFT_STATUSES },
  };
  Object.assign(filter, revisionPersonFilter({ author, involvedUserId }));
  const doc = await FeatureRevisionModel.findOne(filter, { log: 0 }).sort({
    dateUpdated: -1,
  });

  return doc ? toInterface(doc, context, feature) : null;
}

export async function getRevision({
  context,
  organization,
  featureId,
  feature,
  version,
  includeLog = false,
}: {
  context: ReqContext | ApiReqContext;
  organization: string;
  featureId: string;
  // Parent feature. Drives env applicability filtering and v2 inheritance
  // expansion so rules scoped to envs no longer in the feature's project
  // are scrubbed and rules on a parent env surface in inheriting children.
  feature: RevisionFeatureContext | undefined;
  version: number;
  includeLog?: boolean;
}) {
  if (version && typeof version !== "number") return null;
  const doc = await FeatureRevisionModel.findOne({
    organization,
    featureId,
    version,
  }).select(includeLog ? undefined : "-log");

  return doc ? toInterface(doc, context, feature) : null;
}

export async function getRevisionsByVersions({
  context,
  organization,
  featureId,
  feature,
  versions,
}: {
  context: ReqContext | ApiReqContext;
  organization: string;
  featureId: string;
  feature: RevisionFeatureContext | undefined;
  versions: number[];
}) {
  const docs = await FeatureRevisionModel.find({
    organization,
    featureId,
    version: { $in: versions },
  }).select("-log");

  return docs.map((doc) => toInterface(doc, context, feature));
}

// Fields excluded in sparse mode: large/unused payload for list-view callers.
const SPARSE_REVISION_PROJECTION = {
  log: 0,
  rules: 0,
  defaultValue: 0,
  environmentsEnabled: 0,
  prerequisites: 0,
  archived: 0,
  // Keep the small envelope fields: the approval inbox derives who may review
  // a draft from its staged project and targeting.
  "metadata.description": 0,
  "metadata.jsonSchema": 0,
  "metadata.customFields": 0,
  baseVersion: 0,
  datePublished: 0,
  publishedBy: 0,
  requiresReview: 0,
};

export async function getRevisionsByStatus(
  context: ReqContext,
  statuses: string[],
  {
    sparse = false,
    featuresByFeatureId,
    featureIds,
  }: {
    sparse?: boolean;
    featuresByFeatureId?: Record<string, RevisionFeatureContext | undefined>;
    featureIds?: string[];
  } = {},
) {
  const projection = sparse ? SPARSE_REVISION_PROJECTION : { log: 0 };
  const revisions = await FeatureRevisionModel.find(
    {
      organization: context.org.id,
      status: { $in: statuses },
      ...(featureIds ? { featureId: { $in: featureIds } } : {}),
    },
    projection,
  );

  return revisions
    .filter((r) => !!r)
    .map((r) => toInterface(r, context, featuresByFeatureId?.[r.featureId]));
}

/**
 * Normalize a `rules` input to the canonical v2 `FeatureRule[]` shape. v2
 * arrays pass through; v1 records get env inheritance applied before
 * flattening so a legacy caller's sparse `{dev: [r1]}` writes a rule scoped
 * to dev and any envs that inherit from dev. `applicableEnvs` is seeded from
 * org envs + feature project so fully-covering rules collapse to
 * `allEnvironments: true`. Always runs `ensureUniqueRuleIds` on the way out
 * so a buggy v2 caller passing duplicate ids can't smuggle them onto disk.
 * Exported for unit testing.
 */
export function normalizeRulesInputToV2(
  rulesInput: unknown,
  opts: { orgEnvs: Environment[]; featureProject?: string },
): FeatureRule[] {
  if (rulesInput === undefined || rulesInput === null) return [];

  let flat: FeatureRule[];
  if (isV2RevisionRules(rulesInput)) {
    flat = rulesInput
      .filter(isPlausibleFeatureRule)
      .map((r) => upgradeFeatureRule(r));
  } else {
    const record = rulesInput as Record<string, FeatureRule[] | undefined>;
    const inheritedRecord = applyEnvironmentInheritance(opts.orgEnvs, record);
    const upgraded: V1RulesByEnv = {};
    for (const [envId, envRules] of Object.entries(inheritedRecord)) {
      upgraded[envId] = (envRules || [])
        .filter(isPlausibleFeatureRule)
        .map((r) => upgradeFeatureRule(r as FeatureRule) as V1FeatureRule);
    }
    const applicableEnvs = getApplicableEnvIds(
      opts.orgEnvs,
      opts.featureProject,
    );
    flat = flattenV1ToV2Rules(upgraded, {
      envOrder: opts.orgEnvs.map((e) => e.id),
      applicableEnvs,
    });
  }

  // Persistence-safe: dedupe ids so the v2 array pass-through can't persist
  // a colliding-id payload from a buggy upstream caller. `flattenV1ToV2Rules`
  // already produces unique ids on the v1 record path, so this is a no-op
  // there.
  const { rules: deduped, collisions } = ensureUniqueRuleIds(flat);
  if (collisions.length > 0) {
    logger.warn(
      { featureProject: opts.featureProject, collisions },
      "Duplicate rule ids auto-suffixed in normalizeRulesInputToV2",
    );
  }
  return deduped;
}

// The published revision a flag starts on, unsaved.
export function initialRevision(
  feature: FeatureInterface,
  user: EventUser | null,
  environments: string[],
  date: Date = new Date(),
  comment?: string,
): FeatureRevisionInterface {
  const rules: FeatureRule[] = (feature.rules ?? [])
    .filter(isPlausibleFeatureRule)
    .map((r) => upgradeFeatureRule(r));
  const environmentsEnabled: Record<string, boolean> = {};
  environments.forEach((env) => {
    environmentsEnabled[env] =
      feature.environmentSettings?.[env]?.enabled ?? false;
  });

  return {
    organization: feature.organization,
    featureId: feature.id,
    // Above 1 for a flag last published before revisions existed
    version: feature.version,
    dateCreated: date,
    dateUpdated: date,
    datePublished: date,
    createdBy: user,
    baseVersion: 0,
    status: "published",
    publishedBy: user,
    comment: comment ?? "",
    defaultValue: feature.defaultValue,
    rules,
    environmentsEnabled,
    prerequisites: feature.prerequisites || [],
    archived: feature.archived ?? false,
    // A feature can be created already attached to a holdout; omitting it here
    // left revision 1 disagreeing with the feature document.
    holdout: feature.holdout ?? null,
    metadata: featureMetadataEnvelope(feature),
  };
}

export async function createInitialRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  user: EventUser | null,
  environments: string[],
  date?: Date,
  comment?: string,
) {
  const doc = await FeatureRevisionModel.create(
    initialRevision(feature, user, environments, date, comment),
  );
  return toInterface(doc, context, feature);
}

export async function ensureLiveRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
): Promise<boolean> {
  const stored = await FeatureRevisionModel.exists({
    organization: feature.organization,
    featureId: feature.id,
    version: feature.version,
  });
  if (stored) return true;
  try {
    await createInitialRevision(
      context,
      feature,
      null,
      context.environments,
      feature.dateCreated,
    );
    return true;
  } catch (e) {
    // Another read stored it first
    if (isDuplicateKeyError(e)) return true;
    logger.warn(
      { err: e, featureId: feature.id, orgId: feature.organization },
      "Could not store the live revision of a flag last published before revisions",
    );
    return false;
  }
}

export async function createRevisionFromLegacyDraft(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
) {
  if (!feature.legacyDraft) return;
  const doc = await FeatureRevisionModel.create(feature.legacyDraft);
  return toInterface(doc, context, feature);
}

async function getLastRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
): Promise<FeatureRevisionInterface | null> {
  const lastRevision = (
    await FeatureRevisionModel.find({
      organization: context.org.id,
      featureId: feature.id,
    })
      .sort({ version: -1 })
      .limit(1)
  )[0];

  return lastRevision ? toInterface(lastRevision, context, feature) : null;
}

type PrepareFeatureRevisionParams = {
  context: ReqContext | ApiReqContext;
  feature: FeatureInterface;
  user: EventUser;
  environments: string[];
  baseVersion?: number;
  changes?: Partial<FeatureRevisionInterface>;
  // Not a `changes` field: a draft forked from a revert must not inherit the marker.
  revertedFrom?: number;
  comment?: string;
  title?: string;
};

export async function prepareFeatureRevision({
  context,
  feature,
  user,
  environments,
  baseVersion,
  changes,
  revertedFrom,
  comment,
  title,
  unsavedLive,
}: PrepareFeatureRevisionParams & {
  // A flag not saved yet: the revision it will start on.
  unsavedLive?: FeatureRevisionInterface;
}): Promise<{
  revision: FeatureRevisionInterface;
  baseRevision: FeatureRevisionInterface;
  baseVersion: number;
}> {
  // createRevision may reassign this initial version if a concurrent insert wins.
  const lastRevision = unsavedLive ?? (await getLastRevision(context, feature));
  const newVersion = lastRevision ? lastRevision.version + 1 : 1;

  const defaultValue =
    changes && "defaultValue" in changes
      ? changes.defaultValue
      : feature.defaultValue;

  const rules: FeatureRule[] =
    changes && "rules" in changes && changes.rules !== undefined
      ? normalizeRulesInputToV2(changes.rules as unknown, {
          orgEnvs: getEnvironments(context.org),
          featureProject: feature.project,
        })
      : (feature.rules ?? [])
          .filter(isPlausibleFeatureRule)
          .map((r) => upgradeFeatureRule(r));

  // All fields are always written as a complete snapshot so revisions are
  // self-contained and HEAD can be set to any revision without base traversal.
  // Legacy documents missing these fields are handled defensively at read/apply time.
  const environmentsEnabled: Record<string, boolean> = Object.fromEntries(
    environments.map((env) => [
      env,
      changes?.environmentsEnabled?.[env] ??
        feature.environmentSettings?.[env]?.enabled ??
        false,
    ]),
  );
  const prerequisites = changes?.prerequisites ?? feature.prerequisites ?? [];
  const archived = changes?.archived ?? feature.archived ?? false;
  const featureMetadataSnapshot: RevisionMetadata =
    featureMetadataEnvelope(feature);
  // Always store a complete snapshot. Partial changes (e.g. { neverStale: true })
  // are merged on top so other metadata fields aren't silently dropped.
  const metadata: RevisionMetadata = changes?.metadata
    ? { ...featureMetadataSnapshot, ...changes.metadata }
    : featureMetadataSnapshot;
  // holdout: explicit null in changes = remove; undefined/absent = carry forward from live
  const holdout =
    "holdout" in (changes ?? {})
      ? (changes!.holdout ?? null)
      : (feature.holdout ?? null);

  if (!baseVersion) baseVersion = lastRevision?.version;
  if (!baseVersion) {
    throw new Error("can not determine base version for new revision");
  }

  const baseRevision =
    lastRevision?.version === baseVersion
      ? lastRevision
      : await getRevision({
          context,
          organization: feature.organization,
          featureId: feature.id,
          feature,
          version: baseVersion,
        });

  if (!baseRevision) {
    throw new Error("can not find a base revision");
  }
  const status = "draft";
  // Preflight validation and the first insert attempt must use the same next version.
  const revision = {
    organization: feature.organization,
    featureId: feature.id,
    version: newVersion,
    dateCreated: new Date(),
    dateUpdated: new Date(),
    datePublished: null,
    createdBy: user,
    baseVersion: baseVersion || feature.version,
    status,
    publishedBy: null,
    comment: comment || "",
    ...(title ? { title } : {}),
    ...(changes?.revertedFromVersion !== undefined
      ? { revertedFromVersion: changes.revertedFromVersion }
      : {}),
    defaultValue,
    rules,
    environmentsEnabled,
    prerequisites,
    archived,
    metadata,
    holdout,
    ...(revertedFrom !== undefined ? { revertedFrom } : {}),
  } as FeatureRevisionInterface;

  return {
    revision: normalizeFeatureJSONValues(
      // Like the values above, metadata inherits live plus changes; baseRevision is only the merge baseline.
      { valueType: metadata.valueType ?? feature.valueType },
      revision,
      (metadata.valueType ?? feature.valueType) === feature.valueType
        ? feature
        : undefined,
    ),
    baseRevision,
    baseVersion,
  };
}

export async function createRevision({
  context,
  feature,
  user,
  environments,
  baseVersion,
  changes,
  publish,
  comment,
  title,
  org,
  canBypassApprovalChecks,
  revertedFrom,
  preInsertValidation,
  savedGroupScopeBaseline,
}: PrepareFeatureRevisionParams & {
  publish?: boolean;
  org: OrganizationInterface;
  canBypassApprovalChecks?: boolean;
  preInsertValidation?: (revision: FeatureRevisionInterface) => Promise<void>;
  // Internal ramp restoration of persisted targeting; never request-supplied.
  savedGroupScopeBaseline?: SavedGroupScopeFeature;
}) {
  const prepared = await prepareFeatureRevision({
    context,
    feature,
    user,
    environments,
    baseVersion,
    changes,
    revertedFrom,
    comment,
    title,
  });
  const { revision, baseRevision } = prepared;
  baseVersion = prepared.baseVersion;

  await assertFeatureSavedGroupScope(
    context,
    featureForSavedGroupValidation(feature, revision),
    savedGroupScopeBaseline ? [feature, savedGroupScopeBaseline] : feature,
  );

  const requiresReview = checkIfRevisionNeedsReview({
    feature,
    baseRevision,
    revision,
    orgEnvironments: getEnvironments(org),
    settings: org.settings,
    requireApprovalsLicensed: context.hasPremiumFeature("require-approvals"),
  });
  if (publish && (!requiresReview || canBypassApprovalChecks)) {
    revision.status = "published";
    revision.publishedBy = user;
    revision.datePublished = new Date();
  } else if (publish && requiresReview) {
    revision.status = "pending-review";
  }

  if (!preInsertValidation) {
    await runValidateFeatureRevisionHooks({
      context,
      feature,
      revision,
      original: baseRevision,
    });
  }

  // Retry the insert on duplicate-key collisions from the
  // (organization, featureId, version) unique index. The first attempt uses
  // the already-assigned `newVersion`; on retry we re-read the max version
  // to pick up the concurrent insert that won the previous race, then
  // reassign `revision.version` before retrying.
  let firstAttempt = true;
  const doc = await createWithVersionRetry(async () => {
    if (!firstAttempt) {
      const latest = await getLastRevision(context, feature);
      revision.version = latest ? latest.version + 1 : 1;
    }
    firstAttempt = false;
    if (preInsertValidation) {
      await runValidateFeatureRevisionHooks({
        context,
        feature,
        revision,
        original: baseRevision,
      });
      await preInsertValidation(revision);
    }
    return FeatureRevisionModel.create(revision);
  });

  // Awaited: a CAS-lost toggle deletes this revision and its log rows, and an
  // insert still in flight would land after that cleanup — stale history a
  // later revision reusing the version number then adopts. Failures still only
  // log; the revision exists either way.
  await context.models.featureRevisionLogs
    .create({
      featureId: revision.featureId,
      version: revision.version,
      action: "new revision",
      subject: `based on revision #${baseVersion || feature.version}`,
      user,
      value: JSON.stringify({
        status: publish ? "published" : "draft",
        comment: comment || "",
        defaultValue: revision.defaultValue,
        rules: revision.rules,
        environmentsEnabled: revision.environmentsEnabled,
        prerequisites: revision.prerequisites,
        archived: revision.archived,
        metadata: revision.metadata,
        holdout: revision.holdout,
      }),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  return toInterface(doc, context, feature);
}

// Whether a change to an approved draft sends it back for review: it does when
// the change, judged against `base` by the publish-time classifier, needs
// approval under a rule that resets review on change.
function changeResetsApproval(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  base: FeatureRevisionInterface,
  revision: FeatureRevisionInterface,
): boolean {
  // The legacy boolean setting has no reset-on-change switch.
  if (!Array.isArray(context.org.settings?.requireReviews)) return false;
  const { rules } = getRevisionReviewRequirement({
    feature,
    baseRevision: base,
    revision,
    orgEnvironments: getEnvironments(context.org),
    settings: context.org.settings,
    requireApprovalsLicensed: context.hasPremiumFeature("require-approvals"),
  });
  return rules.some(
    (rule) =>
      "resetReviewOnChange" in rule && rule.resetReviewOnChange === true,
  );
}

// An armed draft that comes to launch a draft experiment it doesn't start can't
// land it: its publish would leave the experiment unstarted. The edit disarms
// it instead.
async function editMakesArmedDraftLaunch(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  proposed: FeatureRevisionInterface,
  changes: RevisionChanges,
): Promise<boolean> {
  if (
    !revision.autoPublishOnApproval ||
    !("rules" in changes || "experimentActions" in changes)
  )
    return false;
  // Imported late: the armed-publish module imports this one.
  const { draftExperimentsLaunchedBy } = await import(
    "back-end/src/api/features/autoPublishOnApproval"
  );
  return (
    (await draftExperimentsLaunchedBy(context, feature, proposed)).length > 0
  );
}

// An edit is judged on its own, against the draft as approved. A draft that
// predates full snapshots reads its absent fields from live on both sides.
function editResetsApproval(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  changes: RevisionChanges,
): boolean {
  const before = fillRevisionFromFeature(revision, feature);
  // The classifier counts every ramp action it is handed as a change (a live
  // base never carries pending ones), so it gets only what this edit added,
  // rewrote, or removed. Compared as stored, so an action rebuilt with explicit
  // `undefined` keys still matches its persisted copy.
  const stored = (action: RevisionRampAction): RevisionRampAction =>
    JSON.parse(JSON.stringify(action));
  const prior = (revision.rampActions ?? []).map(stored);
  const next =
    changes.rampActions !== undefined ? changes.rampActions.map(stored) : prior;
  const rampActions = [
    ...next.filter((a) => !prior.some((p) => isEqual(p, a))),
    ...prior.filter((p) => !next.some((a) => isEqual(a, p))),
  ];
  return changeResetsApproval(
    context,
    feature,
    { ...revision, ...before, rampActions: [] },
    { ...revision, ...before, ...changes, rampActions },
  );
}

// What a rebase hands `updateRevision`: the live revision it merged with and
// what the merge reports the draft still changes against it.
export type RebaseMerge = {
  live: FeatureRevisionInterface;
  merged: MergeResultChanges;
};

// A rebase re-sends every field merged with live, so it is judged the way
// publish judges a draft: what it still changes against the new live. Pending
// ramp actions were approved with the draft and the merge does not touch them.
function rebaseResetsApproval(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  { live, merged }: RebaseMerge,
): boolean {
  const base = {
    ...revision,
    ...liveRevisionFromFeature(live, feature),
    rampActions: [],
  };
  return changeResetsApproval(context, feature, base, { ...base, ...merged });
}

// The `RevisionChanges` keys that are content — what a revision publishes —
// as opposed to bookkeeping (`title`, `comment`, `baseVersion`). Editing one on
// an approved draft is what can send it back for review.
export const REVISION_CONTENT_FIELDS = [
  "defaultValue",
  "rules",
  "environmentsEnabled",
  "prerequisites",
  "archived",
  "metadata",
  "holdout",
  "rampActions",
] as const satisfies readonly (keyof RevisionChanges)[];

// Pure computation of what updateRevision() will validate and persist; no writes
export function computeRevisionUpdate(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  changes: RevisionChanges,
  { rebase }: { rebase?: RebaseMerge } = {},
): {
  normalizedChanges: RevisionChanges;
  status: FeatureRevisionInterface["status"];
  proposedRevision: FeatureRevisionInterface;
  // True when the edit knocked a verdict-bearing status (approved /
  // changes-requested) back to pending-review. Verdicts aren't deleted — they
  // flip to "-stale" variants (see `staleReviews`) so they stay attributable
  // without counting as active verdicts.
  clearReviews: boolean;
  // True when a content edit invalidated the revert marker.
  clearRevertedFrom: boolean;
  // The `reviews` array to persist when `clearReviews` is true: prior active
  // verdicts demoted to "approved-stale" / "changes-requested-stale".
  staleReviews: FeatureRevisionInterface["reviews"];
} {
  let status = revision.status;

  const hasMutableChange = REVISION_CONTENT_FIELDS.some((f) => f in changes);

  if (hasMutableChange) {
    if (
      !(
        revision.status === "draft" ||
        revision.status === "pending-review" ||
        revision.status === "approved" ||
        revision.status === "changes-requested"
      )
    ) {
      throw new Error(
        revision.status === "pending-parent"
          ? "This revision is held by a ramp schedule, so it can't be edited."
          : "This draft was already published or discarded, so it can no longer be edited.",
      );
    }
    // Reset changes-requested back to pending-review whenever any content changes.
    if (revision.status === "changes-requested") {
      status = "pending-review";
    }
  }

  // Persistence chokepoint: rules go through `normalizeRulesInputToV2`
  // (also dedups ids and logs collisions). No-op on already-v2 arrays.
  const currentValueType = revision.metadata?.valueType ?? feature.valueType;
  const valueType = changes.metadata?.valueType ?? currentValueType;
  const normalizedRules =
    "rules" in changes && changes.rules !== undefined
      ? {
          ...changes,
          rules: normalizeRulesInputToV2(changes.rules as unknown, {
            orgEnvs: getEnvironments(context.org),
            featureProject: feature.project,
          }),
        }
      : changes;
  const normalizedChanges: RevisionChanges = normalizeFeatureJSONValues(
    { valueType },
    {
      ...(valueType !== currentValueType
        ? { defaultValue: revision.defaultValue, rules: revision.rules }
        : {}),
      ...normalizedRules,
    },
    valueType === currentValueType ? revision : undefined,
  );

  // An approval was given for the draft as it stood. Derived here from the
  // edit itself, so no caller can add a gated change under a standing approval.
  if (
    revision.status === "approved" &&
    hasMutableChange &&
    (rebase
      ? rebaseResetsApproval(context, feature, revision, rebase)
      : editResetsApproval(context, feature, revision, normalizedChanges))
  ) {
    status = "pending-review";
  }

  // Compared by value, not presence: a rebase re-sends every mutable field.
  const clearRevertedFrom =
    revision.revertedFrom !== undefined &&
    REVISION_CONTENT_FIELDS.some(
      (f) =>
        f in normalizedChanges && !isEqual(normalizedChanges[f], revision[f]),
    );

  const clearReviews =
    status === "pending-review" && revision.status !== "pending-review";
  const staleReviews = clearReviews
    ? staleVerdicts(revision.reviews)
    : undefined;

  return {
    normalizedChanges,
    status,
    proposedRevision: {
      ...revision,
      ...normalizedChanges,
      status,
      ...(clearReviews ? { reviews: staleReviews } : {}),
      ...(clearRevertedFrom ? { revertedFrom: undefined } : {}),
    },
    clearRevertedFrom,
    clearReviews,
    staleReviews,
  };
}

// Best-effort early hook run before side-effect writes; updateRevision() re-runs hooks authoritatively
export async function prevalidateRevisionUpdate(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  changes: RevisionChanges,
): Promise<void> {
  const { proposedRevision } = computeRevisionUpdate(
    context,
    feature,
    revision,
    changes,
  );
  await assertFeatureSavedGroupScope(
    context,
    featureForSavedGroupValidation(feature, proposedRevision),
    featureForSavedGroupValidation(feature, revision),
  );
  await runValidateFeatureRevisionHooks({
    context,
    feature,
    revision: proposedRevision,
    original: revision,
  });
}

// `changes` is `$set` verbatim: top-level keys are patched, but a nested object
// like `metadata` REPLACES its stored counterpart. Pass a complete envelope —
// merge onto the draft's existing one first, as `createOrUpdateDraftWithChanges`
// does — or the keys you leave out are dropped.
// Thrown only for callers that opt into the content guard below, so they can
// answer with a conflict instead of a generic failure.
export class RevisionContentChangedError extends Error {
  constructor() {
    super("This revision changed while the request was in flight");
  }
}

export async function updateRevision(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  changes: RevisionChanges,
  log: Omit<RevisionLog, "timestamp">,
  // Rebase is the only content-mutating path allowed while "lock edits" is
  // active (keeps the scheduled draft mergeable); all other edits are frozen.
  {
    bypassScheduleLock = false,
    // Compare-and-set on content via the caller's `dateUpdated`: an edit that
    // landed since their read wins. Opt-in, so other callers keep last-write-wins.
    guardDateUpdated = false,
    rebase,
  }: {
    bypassScheduleLock?: boolean;
    guardDateUpdated?: boolean;
    rebase?: RebaseMerge;
  } = {},
) {
  if (!bypassScheduleLock && isRevisionEditLockedBySchedule(revision)) {
    throw new Error(
      "This draft is locked for a scheduled publish. Cancel the schedule before editing.",
    );
  }

  const {
    normalizedChanges,
    status,
    proposedRevision,
    clearReviews,
    clearRevertedFrom,
    staleReviews,
  } = computeRevisionUpdate(context, feature, revision, changes, { rebase });

  await assertFeatureSavedGroupScope(
    context,
    featureForSavedGroupValidation(feature, proposedRevision),
    featureForSavedGroupValidation(feature, revision),
  );

  await runValidateFeatureRevisionHooks({
    context,
    feature,
    revision: proposedRevision,
    original: revision,
  });
  const disarm =
    editDisarmsFeatureDraft(context, proposedRevision) ||
    (await editMakesArmedDraftLaunch(
      context,
      feature,
      revision,
      proposedRevision,
      normalizedChanges,
    ));
  // The bypass was given for the draft as it was armed; a gated edit since
  // takes it back, leaving the publish to wait on approval like any other.
  const dropsBypass =
    !disarm &&
    !!revision.scheduledPublishBypassApproval &&
    !rebase &&
    REVISION_CONTENT_FIELDS.some((f) => f in normalizedChanges) &&
    editResetsApproval(context, feature, revision, normalizedChanges);

  // Track contributors by identity, and the key behind an edit in either mode,
  // via atomic $addToSet, sent only for new values: FerretDB 2.x duplicates the
  // field on a no-op $addToSet beside $set.
  const contributorId = eventUserIdentity(log.user);
  const editorKey = log.user?.type === "api_key" ? log.user.apiKey : "";
  const addToSet = {
    ...(contributorId !== null &&
    !revision.contributors?.includes(contributorId)
      ? { contributors: contributorId }
      : {}),
    ...(editorKey && !revision.editorKeys?.includes(editorKey)
      ? { editorKeys: editorKey }
      : {}),
  };
  const unset = {
    ...(clearRevertedFrom ? { revertedFrom: 1 } : {}),
    ...(disarm ? { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 } : {}),
    ...(dropsBypass ? { scheduledPublishBypassApproval: 1 } : {}),
  };

  // `status` rides the FILTER: the `status` being written was COMPUTED from the
  // caller's copy (an edit can demote an approval), so a status that moved
  // underneath us means that computation is stale and must not land. Same rule
  // as the generic engine's `writeContentEdit`.
  const doc = await FeatureRevisionModel.findOneAndUpdate(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: revision.status,
      ...(guardDateUpdated ? { dateUpdated: revision.dateUpdated } : {}),
    },
    {
      $set: {
        ...normalizedChanges,
        status,
        dateUpdated: new Date(),
        // A rebase (baseVersion advances) that keeps the approval standing
        // (review not reset) re-anchors the approval to the new live version.
        // Without this, staleApproval stays true forever and publishing
        // deadlocks under requireRebaseBeforePublish — rebasing never clears it.
        ...(normalizedChanges.baseVersion !== undefined && status === "approved"
          ? { approvedBaseVersion: normalizedChanges.baseVersion }
          : {}),
        // The edit invalidated standing verdicts — demote them to "-stale" so
        // policy hooks and the REST API don't count approvals made against
        // older content, while the UI can still attribute them.
        ...(clearReviews ? { reviews: staleReviews } : {}),
        ...(disarm ? { autoPublishOnApproval: false } : {}),
      },
      // The reset starts a new review cycle, so it takes a new cycle number —
      // atomically, like every other cycle start.
      ...(clearReviews ? { $inc: { reviewCycle: 1 } } : {}),
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
      ...(Object.keys(addToSet).length ? { $addToSet: addToSet } : {}),
    },
    { new: true },
  );
  if (!doc) {
    if (guardDateUpdated) throw new RevisionContentChangedError();
    throw new Error(
      "This revision changed while the request was in flight — reload and try again.",
    );
  }

  // Fire and forget - no route that updates the revision expects the log to be there immediately
  context.models.featureRevisionLogs
    .create({
      ...log,
      featureId: revision.featureId,
      version: revision.version,
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  const updatedRevision = toInterface(doc, context, feature);
  const verdicts = (r: FeatureRevisionInterface) =>
    (r.reviews ?? []).map((review) => review.status);
  if (
    disarm ||
    status !== revision.status ||
    !isEqual(verdicts(revision), verdicts(updatedRevision))
  ) {
    await recountReviewBadges(context, updatedRevision);
  }
  if (disarm) {
    logScheduledPublishChange(context, revision, {
      action: "cancel scheduled publish",
    });
  }

  // Linkage sync whenever draft rules change.
  if ("rules" in changes) {
    await syncLinkagesAfterDraftWrite(
      context,
      revision,
      [revision.rules, changes.rules],
      "updateRevision",
    );
  }

  return updatedRevision;
}

// The merge a publish lands, so the published record can hold it.
export type PublishRebase = {
  result: MergeResultChanges;
  environmentIds: string[];
};

// What the publish lands, written on the record the way a manual rebase writes
// it: the merge over live, project scopes scrubbed. A current draft keeps its
// base version and lands its own content.
function landedRecord(
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  rebase: PublishRebase,
) {
  return rebasedRevisionChanges({
    feature,
    revision,
    liveVersion: feature.version,
    result: rebase.result,
    environmentIds: rebase.environmentIds,
    pruneRampActions: false,
  });
}

// The live record as hooks see it, so they judge what this publish changes.
export function liveRevisionBeforePublish(
  revision: FeatureRevisionInterface,
  feature: FeatureInterface,
): FeatureRevisionInterface {
  return {
    ...revision,
    ...liveRevisionFromFeature(
      {
        version: feature.version,
        defaultValue: feature.defaultValue,
        rules: feature.rules ?? [],
      },
      feature,
    ),
  };
}

// Pure computation of the changes markRevisionAsPublished() will validate and persist
export function computeRevisionPublishChanges(
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  user: EventUser,
  comment: string | undefined,
  rebase: PublishRebase,
): Partial<FeatureRevisionInterface> {
  const landed = landedRecord(feature, revision, rebase).changes;
  return {
    ...landed,
    ...getFeatureRevisionValueUpdatesForPublish(feature, landed),
    status: "published",
    publishedBy: user,
    datePublished: new Date(),
    dateUpdated: new Date(),
    comment: revision.comment ? revision.comment : comment,
    // Opportunistic disk sync of the computed tuple id for legacy docs
    // (deterministic — see the schema comment); no-op for minted docs.
    ...(revision.id ? { id: revision.id } : {}),
  };
}

export async function markRevisionAsPublished(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  user: EventUser,
  rebase: PublishRebase,
  comment?: string,
): Promise<Date | null> {
  // "re-publish" only applies to a revision that was already live; publishing
  // an approved (or otherwise in-flight) draft for the first time is a "publish".
  const action = revision.status === "published" ? "re-publish" : "publish";

  const changes = computeRevisionPublishChanges(
    feature,
    revision,
    user,
    comment,
    rebase,
  );

  await runValidateFeatureRevisionHooks({
    context,
    feature,
    revision: {
      ...revision,
      ...changes,
    },
    original: liveRevisionBeforePublish(revision, feature),
  });

  // Guarded, like the bulk claim: unguarded, two concurrent publishes of the
  // same revision both report success, and the loser's compensation reopens the
  // WINNER's published revision. The claim also disarms the now-spent schedule
  // and auto-publish arming.
  const { claimed, claimStamp } = await applyRevisionPublishClaim(
    revision,
    changes,
    revisionClaimBaseline(revision),
  );
  if (!claimed) {
    throw new ConflictError(
      `Revision ${revision.version} of "${revision.featureId}" was published concurrently; retry`,
    );
  }

  await logRebaseAtPublish(context, feature, revision, user, rebase);
  // Fire and forget - no route that marks the revision as published expects the log to be there immediately
  // Note: no comment in the payload — publish events are plain lifecycle
  // markers. Any publish-time comment only feeds the revision description
  // fallback (computeRevisionPublishChanges), not the log.
  context.models.featureRevisionLogs
    .create({
      featureId: revision.featureId,
      version: revision.version,
      action,
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  await dispatchRevisionPublishedHook(context, revision);

  return claimStamp;
}

// The rebase a publish performed on a draft behind live, logged ahead of the
// publish entry the way a manual rebase is.
async function logRebaseAtPublish(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  user: EventUser,
  rebase: PublishRebase,
): Promise<void> {
  if (revision.baseVersion === feature.version) return;
  try {
    await context.models.featureRevisionLogs.create({
      featureId: revision.featureId,
      version: revision.version,
      action: "rebase",
      subject: `on top of revision #${feature.version} at publish`,
      user,
      value: landedRecord(feature, revision, rebase).logValue,
    });
  } catch (e) {
    logger.error(e, "Error creating revisionlog");
  }
}

// The guarded publish transition, shared by every path that claims one: single
// publish, bulk, and the scheduler. Guards on the baseline the caller computed
// its changes from (status + dateUpdated), so any outside change since then
// aborts the claim instead of overwriting it.
//
// `changes` is the caller's, not recomputed here — the pre-write hook payload and
// the stamp that lands must be the same values.
async function applyRevisionPublishClaim(
  revision: FeatureRevisionInterface,
  changes: Partial<FeatureRevisionInterface>,
  expected: { status: string; dateUpdated: Date },
): Promise<{ claimed: boolean; claimStamp: Date | null }> {
  const outcome = await casUpdate(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
    },
    // dateCreated rides along so the fallback below is actually fetched
    // (casUpdate projects guardFields only); it's immutable, so guarding on
    // it is a no-op for the write filter.
    ["status", "dateUpdated", "dateCreated"],
    (current) => {
      if (
        current.status !== expected.status ||
        (current.dateUpdated ?? current.dateCreated)?.getTime() !==
          expected.dateUpdated.getTime()
      ) {
        return null;
      }
      return {
        $set: { ...changes, autoPublishOnApproval: false },
        $unset: { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 },
      };
    },
  );
  // The claim's datePublished is its fingerprint: compensation restores the
  // revision only while the doc still carries THIS claim's stamp, so a
  // concurrent legitimate publish (which re-stamps its own datePublished)
  // can't be reverted by our rollback.
  return {
    claimed: outcome === "applied",
    claimStamp: outcome === "applied" ? (changes.datePublished ?? null) : null,
  };
}

/** The baseline a revision read in this request represents. */
function revisionClaimBaseline(revision: FeatureRevisionInterface): {
  status: string;
  dateUpdated: Date;
} {
  return {
    status: revision.status,
    dateUpdated: revision.dateUpdated ?? revision.dateCreated,
  };
}

// Bulk-publish claim: side-effect-free, guarded on the PLAN-time baseline rather
// than the revision as read, so any change between planning and committing aborts
// before any live write. Hooks already ran at plan time; the revision log entry
// and published-hook dispatch are deferred to
// emitFeatureRevisionPublishedSideEffects.
export async function claimFeatureRevisionAsPublished(
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  user: EventUser,
  expected: { status: string; dateUpdated: Date },
  rebase: PublishRebase,
  comment?: string,
): Promise<{ claimed: boolean; claimStamp: Date | null }> {
  return applyRevisionPublishClaim(
    revision,
    computeRevisionPublishChanges(feature, revision, user, comment, rebase),
    expected,
  );
}

// Compensation for a failed bulk publish: put a claimed revision back to its
// pre-claim state (status, publish stamps, schedule, arming). Guarded on the claimed
// "published" status so it can't clobber an unrelated later change.
//
// Returns whether the revision was actually reopened. It is NOT when the
// claimStamp fingerprint no longer matches (a concurrent legitimate publish
// re-stamped it) — the revision stays published under that other publish, and
// the caller must treat this no-op as a failed release so the item is reported
// stuck-published rather than a clean rollback.
export async function restoreFeatureRevisionAfterFailedBulkPublish(
  original: FeatureRevisionInterface,
  claimStamp: Date | null,
): Promise<boolean> {
  const filter = {
    organization: original.organization,
    featureId: original.featureId,
    version: original.version,
    status: "published" as const,
    // The claim's fingerprint: a concurrent legitimate publish re-stamps
    // datePublished, making this rollback a no-op instead of reverting it.
    ...(claimStamp ? { datePublished: claimStamp } : {}),
  };
  // A behind-live claim rebased the record; put every rebased field back,
  // dropping the ones the draft never carried.
  const rebased: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const field of REBASED_REVISION_FIELDS) {
    if (original[field] === undefined) unset[field] = 1;
    else rebased[field] = original[field];
  }
  const update = (withLockOthers: boolean) => ({
    ...(Object.keys(unset).length ? { $unset: unset } : {}),
    $set: {
      ...rebased,
      status: original.status,
      publishedBy: original.publishedBy ?? null,
      datePublished: original.datePublished ?? null,
      comment: original.comment ?? null,
      ...(original.dateUpdated ? { dateUpdated: original.dateUpdated } : {}),
      autoPublishOnApproval: !!original.autoPublishOnApproval,
      ...(original.autoPublishEnabledBy
        ? { autoPublishEnabledBy: original.autoPublishEnabledBy }
        : {}),
      ...(original.scheduledPublishAt
        ? {
            scheduledPublishAt: original.scheduledPublishAt,
            scheduledPublishLockEdits: original.scheduledPublishLockEdits,
            scheduledPublishLockOthers:
              withLockOthers && original.scheduledPublishLockOthers,
            scheduledPublishBypassApproval:
              original.scheduledPublishBypassApproval,
          }
        : {}),
      ...(original.scheduledPublishAttempts !== undefined
        ? {
            scheduledPublishAttempts: original.scheduledPublishAttempts,
            scheduledPublishLastError:
              original.scheduledPublishLastError ?? null,
            scheduledPublishNextAttemptAt:
              original.scheduledPublishNextAttemptAt ?? null,
            scheduledPublishGaveUpAt: original.scheduledPublishGaveUpAt ?? null,
          }
        : {}),
    },
  });
  try {
    const res = await FeatureRevisionModel.updateOne(filter, update(true));
    return res.matchedCount > 0;
  } catch (e) {
    // A sibling draft armed a lock-others schedule while we held the claim
    // (the claim's $unset freed the partial-index slot). Restore without the
    // lock rather than stranding the revision as published.
    if (!isPublishLockIndexConflict(e)) throw e;
    const res = await FeatureRevisionModel.updateOne(filter, update(false));
    return res.matchedCount > 0;
  }
}

/**
 * The side effects claimFeatureRevisionAsPublished deferred: the revision log
 * entry and the published-hook dispatch. Run by the bulk publisher only after
 * the whole commit succeeded.
 */
export async function emitFeatureRevisionPublishedSideEffects(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  revision: FeatureRevisionInterface,
  user: EventUser,
  rebase: PublishRebase,
): Promise<void> {
  const action = revision.status === "published" ? "re-publish" : "publish";
  await logRebaseAtPublish(context, feature, revision, user, rebase);
  context.models.featureRevisionLogs
    .create({
      featureId: revision.featureId,
      version: revision.version,
      action,
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });
  await dispatchRevisionPublishedHook(context, revision);
}

export async function markRevisionAsReviewRequested(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
  comment?: string,
  {
    autoPublishOnApproval,
    scheduledPublishAt = null,
    scheduledPublishLockEdits,
    scheduledPublishLockOthers,
    keepAutoPublish = false,
    requestedReviewers,
  }: {
    autoPublishOnApproval?: boolean;
    // When set, arm a deferred publish for this date (implies auto-publish).
    scheduledPublishAt?: Date | null;
    scheduledPublishLockEdits?: boolean;
    scheduledPublishLockOthers?: boolean;
    // Whatever auto-publish the draft has saved stands, with its armer.
    keepAutoPublish?: boolean;
    // Built by prepareFeatureReviewRequest: policy + manual, carried forward.
    requestedReviewers?: RequestedReviewer[];
  } = {},
) {
  const action = "Review Requested";
  const requestedAt = new Date();

  // A target date implies the unified "armed" auto-publish flag.
  const scheduled = scheduledPublishAt !== null;
  const armed = !!autoPublishOnApproval || scheduled;

  if (scheduled && scheduledPublishLockOthers) {
    await assertNoConflictingPublishLock(
      revision.organization,
      revision.featureId,
      revision.version,
    );
  }

  // The auto-publish later runs with the armer's authority, so record who that
  // was: a user as themselves, an API key as itself, never the author.
  const enabledBy = armed ? context.armerId : null;

  const unset: Record<string, 1> = {};
  if (enabledBy === null && !keepAutoPublish) unset.autoPublishEnabledBy = 1;
  // Re-requesting review without a (new) schedule clears any stale one. With a
  // new schedule, keep the schedule but still reset prior poller-failure state.
  // Either way clear scheduledPublishBypassApproval — request-review never arms
  // an admin-bypass schedule, so a stale flag from a prior schedule-publish arm
  // must not carry over.
  if (scheduled)
    Object.assign(unset, SCHEDULED_PUBLISH_FAILURE_UNSET, {
      scheduledPublishBypassApproval: 1,
    });
  else if (!keepAutoPublish) Object.assign(unset, SCHEDULED_PUBLISH_UNSET);

  try {
    // `status` rides the FILTER, like `reopenRevision` and the generic
    // `submitForReview`: callers screen `status === "draft"` on a copy read
    // several awaits earlier, so a publish landing in that window would be
    // rewritten back to `pending-review` — and, if this call armed a schedule,
    // hand the poller an already-published revision to retry forever.
    const { matchedCount } = await FeatureRevisionModel.updateOne(
      {
        organization: revision.organization,
        featureId: revision.featureId,
        version: revision.version,
        status: "draft",
        ...(requestedReviewers
          ? { requestedReviewers: sameReviewers(revision) }
          : {}),
      },
      {
        $set: {
          status: "pending-review",
          datePublished: null,
          dateUpdated: requestedAt,
          reviewRequestedAt: requestedAt,
          lastActivityAt: requestedAt,
          ...(requestedReviewers
            ? parsedReviewerFields(requestedReviewers)
            : {}),
          comment: comment,
          ...(keepAutoPublish ? {} : { autoPublishOnApproval: armed }),
          ...(scheduled
            ? {
                scheduledPublishAt,
                scheduledPublishLockEdits: !!scheduledPublishLockEdits,
                scheduledPublishLockOthers: !!scheduledPublishLockOthers,
              }
            : {}),
          ...(enabledBy !== null ? { autoPublishEnabledBy: enabledBy } : {}),
          // Requesting review starts a new review cycle — prior verdicts no
          // longer stand (mirrors the revision-log replay semantics). Nothing
          // can add one while the row is a draft, so the copy read is current.
          reviews: staleVerdicts(revision.reviews),
        },
        // Starts a new review cycle. `status` cannot identify one (recall then
        // resubmit returns the row to `pending-review`), so a verdict in flight
        // against the RETRACTED cycle would otherwise satisfy every filter and
        // approve this one. `$inc`, not a value computed from the caller's
        // stale copy — that can move the cycle BACKWARDS, reusing a number an
        // old verdict was formed against.
        $inc: { reviewCycle: 1 },
        ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      },
    );
    if (!matchedCount) {
      throw new ConflictError(
        "This revision is no longer a draft, or its reviewers changed, while the request was in flight. Reload and try again.",
      );
    }
  } catch (e) {
    if (isPublishLockIndexConflict(e)) {
      throw new Error(PUBLISH_LOCK_CONFLICT_MESSAGE);
    }
    throw e;
  }

  // Fire and forget - no route that marks the revision as Review Requested expects the log to be there immediately
  context.models.featureRevisionLogs
    .create({
      featureId: revision.featureId,
      version: revision.version,
      action,
      subject: "",
      user,
      value: JSON.stringify(comment ? { comment } : {}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  // Log the schedule armed with the review request as its own timeline event.
  if (scheduled) {
    logScheduledPublishChange(context, revision, {
      action: "schedule publish",
      scheduledPublishAt: scheduledPublishAt as Date,
      lockEdits: !!scheduledPublishLockEdits,
      lockOthers: !!scheduledPublishLockOthers,
    });
  }
}

// Revisions in review that ask any of these reviewers ("user:<id>",
// "team:<id>"), most recently active first. Read access is the caller's to
// decide from the parent feature.
export async function getFeatureRevisionsAskingReviewers(
  organization: string,
  reviewerKeys: string[],
  { limit, skip }: { limit: number; skip: number },
): Promise<{ featureId: string; version: number }[]> {
  if (!reviewerKeys.length) return [];
  const docs = await FeatureRevisionModel.find({
    organization,
    reviewerKeys: { $in: reviewerKeys },
    status: { $in: [...REVIEW_CYCLE_STATUSES] },
  })
    .select("featureId version")
    .sort({ dateUpdated: -1 })
    .skip(skip)
    .limit(limit)
    .lean();
  return docs.map((d) => ({ featureId: d.featureId, version: d.version }));
}

// Read access is the caller's to decide from the parent feature.
export async function getReviewedFeatureDraftsOf(
  organization: string,
  userId: string,
  limit: number,
): Promise<{ featureId: string; version: number; dateUpdated: Date }[]> {
  const docs = await FeatureRevisionModel.find({
    organization,
    status: { $in: ["approved", "changes-requested"] },
    scheduledPublishAt: null,
    ...revisionPersonFilter({ involvedUserId: userId }),
  })
    .select("featureId version dateUpdated")
    .sort({ dateUpdated: -1 })
    .limit(limit)
    .lean();
  return docs.map((d) => ({
    featureId: d.featureId,
    version: d.version,
    dateUpdated: d.dateUpdated,
  }));
}

// Its author, contributors and reviewers have to-dos by a draft's status,
// verdicts and schedule. For changes to those that no review event reports.
export async function recountReviewBadges(
  context: ReqContext | ApiReqContext,
  revision: Pick<
    FeatureRevisionInterface,
    "createdBy" | "contributors" | "requestedReviewers"
  >,
): Promise<void> {
  await context.models.notificationBadgeStates.dangerousRecountFor(
    [eventUserPersonId(revision.createdBy), ...(revision.contributors ?? [])],
    revision.requestedReviewers,
  );
}

// Read access is the caller's to decide from the parent feature.
export async function getRevisionSummariesByPairs(
  organization: string,
  pairs: { featureId: string; version: number }[],
): Promise<
  (Pick<
    FeatureRevisionInterface,
    | "featureId"
    | "version"
    | "title"
    | "status"
    | "dateUpdated"
    | "requestedReviewers"
    | "reviews"
  > & { endedAt?: Date; authors: string[] })[]
> {
  if (!pairs.length) return [];
  const docs = await FeatureRevisionModel.find({
    organization,
    $or: pairs.map((p) => ({ featureId: p.featureId, version: p.version })),
  })
    .select(
      "featureId version title status dateUpdated datePublished requestedReviewers reviews createdBy contributors",
    )
    .lean();
  return docs.map((d) => ({
    featureId: d.featureId,
    version: d.version,
    ...(d.title ? { title: d.title } : {}),
    status: d.status || "published",
    dateUpdated: d.dateUpdated,
    ...((d.status || "published") === "published"
      ? { endedAt: d.datePublished ?? d.dateUpdated }
      : d.status === "discarded"
        ? { endedAt: d.dateUpdated }
        : {}),
    requestedReviewers: d.requestedReviewers ?? [],
    reviews: d.reviews ?? [],
    authors: [
      eventUserIdentity(d.createdBy),
      ...(migrateContributors(d.contributors as unknown as unknown[]) ?? []),
    ].filter((id): id is string => !!id),
  }));
}

// The union is validated here, not by the loose mongoose subdocument.
function parsedReviewerFields(requestedReviewers: RequestedReviewer[]) {
  return withReviewerKeys(
    z.array(requestedReviewerSchema).parse(requestedReviewers),
  );
}

// Matches the list the caller read, so two editors cannot drop each other's
// changes.
function sameReviewers(
  revision: Pick<FeatureRevisionInterface, "requestedReviewers">,
) {
  return revision.requestedReviewers?.length
    ? revision.requestedReviewers
    : { $in: [null, []] };
}

export async function setFeatureRevisionRequestedReviewers(
  revision: FeatureRevisionInterface,
  next: RequestedReviewer[],
): Promise<void> {
  const now = new Date();
  const { matchedCount } = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: { $in: [...ACTIVE_DRAFT_STATUSES] },
      requestedReviewers: sameReviewers(revision),
    },
    { $set: { ...parsedReviewerFields(next), lastActivityAt: now } },
  );
  if (!matchedCount) {
    throw new ConflictError(
      "The reviewers on this draft changed while the request was in flight. Reload and try again.",
    );
  }
}

export async function touchFeatureRevisionActivity(
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version"
  >,
): Promise<void> {
  await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
    },
    { $set: { lastActivityAt: new Date() } },
  );
}

export async function setAutoPublishOnApproval(
  revision: FeatureRevisionInterface,
  enabled: boolean,
  // User arming the flag; the auto-publish runs with their authority.
  // Cleared on disable (and on enable without a user ID, where the publish
  // falls back to `createdBy`).
  enabledBy: string | null,
) {
  // Status rides the FILTER so auto-publish state can't be stamped onto a
  // revision a concurrent publish already released. Mirrors the CAS guard in
  // the generic `setAutoPublishOnApproval`.
  const { matchedCount } = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: {
        $in: ["draft", "pending-review", "changes-requested", "approved"],
      },
    },
    enabled && enabledBy !== null
      ? {
          $set: {
            autoPublishOnApproval: true,
            autoPublishEnabledBy: enabledBy,
          },
          // "publish when approved" is mutually exclusive with a date — clear any
          // existing schedule.
          $unset: { ...SCHEDULED_PUBLISH_UNSET },
        }
      : {
          $set: { autoPublishOnApproval: enabled },
          // Disarming drops any pending schedule too.
          $unset: { autoPublishEnabledBy: 1, ...SCHEDULED_PUBLISH_UNSET },
        },
  );
  if (!matchedCount) {
    throw new Error(
      "Cannot change auto-publish on a published or discarded revision.",
    );
  }
}

// Poller-failure bookkeeping. Cleared on cancel and on every (re)arm so a fresh
// schedule never inherits a prior schedule's "stuck" state or attempt count.
const SCHEDULED_PUBLISH_FAILURE_UNSET = {
  scheduledPublishAttempts: 1,
  scheduledPublishLastError: 1,
  scheduledPublishNextAttemptAt: 1,
  scheduledPublishGaveUpAt: 1,
} as const;

// Schedule fields cleared together on cancel or when leaving the review cycle.
const SCHEDULED_PUBLISH_UNSET = {
  scheduledPublishAt: 1,
  scheduledPublishLockEdits: 1,
  scheduledPublishLockOthers: 1,
  scheduledPublishBypassApproval: 1,
  ...SCHEDULED_PUBLISH_FAILURE_UNSET,
} as const;

export type ScheduledPublishInput = {
  // Target publish date, or null to cancel the schedule (also disarms auto-publish).
  scheduledPublishAt: Date | null;
  lockEdits?: boolean;
  lockOthers?: boolean;
  // Mark the schedule as an admin bypass-approval override. Callers must only
  // pass true after confirming canBypassApprovalChecks. Persisted so the UI can
  // lock the schedule to cancel-and-re-arm; ignored when canceling.
  bypassApproval?: boolean;
};

// Log a schedule change so additions/changes/cancellations show in the review
// timeline. Fire-and-forget, like the other log writers here.
export function logScheduledPublishChange(
  context: ReqContext | ApiReqContext,
  revision: Pick<FeatureRevisionInterface, "featureId" | "version">,
  {
    action,
    scheduledPublishAt,
    lockEdits,
    lockOthers,
  }: {
    action:
      | "schedule publish"
      | "update scheduled publish"
      | "cancel scheduled publish";
    scheduledPublishAt?: Date;
    lockEdits?: boolean;
    lockOthers?: boolean;
  },
) {
  context.models.featureRevisionLogs
    .create({
      featureId: revision.featureId,
      version: revision.version,
      action,
      subject: "",
      user: context.auditUser,
      value: JSON.stringify(
        action === "cancel scheduled publish"
          ? {}
          : {
              scheduledPublishAt,
              lockEdits: !!lockEdits,
              lockOthers: !!lockOthers,
            },
      ),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog for schedule change");
    });
}

// Arm (or cancel) a deferred publish on a revision. Scheduling implies the armed
// auto-publish flag; canceling disarms it. The publish later runs with
// `enabledBy`'s authority (falls back to the draft author when null).
export async function setRevisionScheduledPublish(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  {
    scheduledPublishAt,
    lockEdits,
    lockOthers,
    bypassApproval,
  }: ScheduledPublishInput,
  enabledBy: string | null,
  // Whether the schedule actually moved; callers dispatch a lifecycle event off
  // this, and the no-op branches below deliberately write nothing.
): Promise<boolean> {
  const filter = {
    organization: revision.organization,
    featureId: revision.featureId,
    version: revision.version,
  };

  if (scheduledPublishAt === null) {
    // Terminal statuses ride the filter: a revision that published or was
    // discarded since the caller's read must not be rewritten. "Something is
    // armed" rides it too — `dateUpdated` is unconditionally in the `$set`, so
    // without it a cancel on an unarmed revision always "modifies", logging a
    // phantom cancellation and bumping `dateUpdated` on an untouched revision.
    // The generic twin early-returns for the same case.
    const res = await FeatureRevisionModel.updateOne(
      {
        ...filter,
        status: { $nin: ["published", "discarded"] },
        $or: [
          { autoPublishOnApproval: true },
          { scheduledPublishAt: { $exists: true } },
        ],
      },
      {
        $set: { autoPublishOnApproval: false, dateUpdated: new Date() },
        $unset: { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 },
      },
    );
    if (res.modifiedCount > 0) {
      await recountReviewBadges(context, revision);
      logScheduledPublishChange(context, revision, {
        action: "cancel scheduled publish",
      });
    }
    return res.modifiedCount > 0;
  }

  if (lockOthers) {
    await assertNoConflictingPublishLock(
      revision.organization,
      revision.featureId,
      revision.version,
    );
  }

  try {
    // Guard against a TOCTOU race: only arm a revision that's still active.
    // Without the status predicate, a revision published/discarded between the
    // caller's read and this write would get schedule/lock fields stamped back
    // onto it — and a stale lock-others doc would keep occupying the partial
    // unique index, blocking future schedules for the feature.
    const { matchedCount } = await FeatureRevisionModel.updateOne(
      {
        ...filter,
        status: { $in: [...ACTIVE_DRAFT_STATUSES] },
        // ...and only one still holding the content this arm was computed against,
        // the same guard the generic dated arm takes. A scalar, because an embedded
        // equality on the revision's content is field-order sensitive.
        dateUpdated: revision.dateUpdated,
      },
      {
        $set: {
          autoPublishOnApproval: true,
          scheduledPublishAt,
          scheduledPublishLockEdits: !!lockEdits,
          scheduledPublishLockOthers: !!lockOthers,
          dateUpdated: new Date(),
          ...(bypassApproval ? { scheduledPublishBypassApproval: true } : {}),
          ...(enabledBy !== null ? { autoPublishEnabledBy: enabledBy } : {}),
        },
        // Clear any prior poller-failure state so a reschedule doesn't keep the
        // "stuck" UI or prematurely escalate logging on the next fire.
        $unset: {
          ...SCHEDULED_PUBLISH_FAILURE_UNSET,
          ...(bypassApproval ? {} : { scheduledPublishBypassApproval: 1 }),
          ...(enabledBy === null ? { autoPublishEnabledBy: 1 } : {}),
        },
      },
    );
    if (!matchedCount) {
      // Covers both guards: a revision that left the active statuses, and one whose
      // content moved since this arm was computed.
      throw new Error(
        "This revision can no longer be scheduled — it was published, discarded, or edited while you were scheduling it.",
      );
    }
  } catch (e) {
    if (isPublishLockIndexConflict(e)) {
      throw new Error(PUBLISH_LOCK_CONFLICT_MESSAGE);
    }
    throw e;
  }

  await recountReviewBadges(context, revision);
  logScheduledPublishChange(context, revision, {
    // Distinguish a first-time arm from an edit to an already-armed schedule.
    action: revision.scheduledPublishAt
      ? "update scheduled publish"
      : "schedule publish",
    scheduledPublishAt,
    lockEdits: !!lockEdits,
    lockOthers: !!lockOthers,
  });
  return true;
}

// Record a failed poller attempt so a stuck schedule is visible (UI + REST)
// instead of silently retrying; cleared on the next publish or cancel.
// Intentionally a raw write — no dateUpdated bump, audit, timeline, or webhook —
// so per-tick retries don't generate notification noise. Keep it that way.
export async function recordScheduledPublishFailure(
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version" | "scheduledPublishAt"
  >,
  message: string,
): Promise<number> {
  // Conditioned on the revision still being OPEN and still carrying the schedule
  // this attempt acted on: a stale worker must not stamp an error onto a revision
  // a concurrent publish closed — the caller would then emit `revision.publishFailed`
  // for a publish that succeeded. Returning 0 tells the caller its attempt is void.
  const doc = await FeatureRevisionModel.findOneAndUpdate(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: { $nin: ["published", "discarded"] },
      scheduledPublishAt: revision.scheduledPublishAt ?? null,
    },
    {
      $set: { scheduledPublishLastError: message },
      $inc: { scheduledPublishAttempts: 1 },
    },
    { new: true },
  ).select("scheduledPublishAttempts");
  return doc?.scheduledPublishAttempts ?? 0;
}

// Raw write (no dateUpdated bump): the stamp is a CAS baseline other flows
// guard on, and recording what landed is not an edit.
export async function setRevisionRampAttachments(
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version"
  >,
  rampAttachments: NonNullable<FeatureRevisionInterface["rampAttachments"]>,
): Promise<void> {
  await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: "published",
    },
    { $set: { rampAttachments } },
  );
}

// Delay the next poller retry of a failing scheduled publish (backoff). The
// due-but-failing revision is skipped until this time so doomed retries space
// out instead of firing every tick. Raw write, like the failure recorder.
export async function setScheduledPublishNextAttempt(
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version" | "scheduledPublishAt"
  >,
  nextAttemptAt: Date,
): Promise<void> {
  await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      // Same arm generation as parking: a backoff computed for the old attempt
      // must not delay a schedule the user has since re-armed.
      scheduledPublishAt: revision.scheduledPublishAt ?? null,
    },
    { $set: { scheduledPublishNextAttemptAt: nextAttemptAt } },
  );
}

// Give up on a failing scheduled publish: clear the schedule (so the poller
// stops selecting it), disarm auto-publish, and stamp scheduledPublishGaveUpAt
// so the UI can flag the abandoned schedule. The draft is left open with
// scheduledPublishLastError preserved for context. Raw write (no dateUpdated
// bump) like the failure recorder — the revision.publishFailed webhook is the
// user-facing signal.
export async function parkScheduledPublish(
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version" | "scheduledPublishAt"
  >,
  // Returns whether the park took effect. A no-op means the revision moved on —
  // published, or re-armed — so the caller must not report a failure for it.
): Promise<boolean> {
  const res = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      // The ARM the poller was working on. A user who cancels and re-arms while a
      // failing attempt is in flight would otherwise have their new schedule
      // cleared by the old attempt giving up. `null` matches a missing field, so
      // an unarmed revision stays the no-op it already was.
      scheduledPublishAt: revision.scheduledPublishAt ?? null,
    },
    {
      $set: {
        scheduledPublishGaveUpAt: new Date(),
        autoPublishOnApproval: false,
      },
      $unset: {
        scheduledPublishAt: 1,
        scheduledPublishLockEdits: 1,
        scheduledPublishLockOthers: 1,
        scheduledPublishBypassApproval: 1,
        scheduledPublishNextAttemptAt: 1,
      },
    },
  );
  return res.matchedCount > 0;
}

// Cross-org poller query for the Agenda job: every armed revision whose date has
// arrived and is still in an active review cycle. Org-agnostic by design (context
// is resolved per-org downstream).
export async function dangerouslyFindRevisionsDueToPublish(
  now: Date,
): Promise<{ organization: string; featureId: string; version: number }[]> {
  const docs = await FeatureRevisionModel.find(
    {
      autoPublishOnApproval: true,
      scheduledPublishAt: { $lte: now },
      status: { $in: [...ACTIVE_DRAFT_STATUSES] },
    },
    { organization: 1, featureId: 1, version: 1 },
  ).lean();
  return docs
    .filter((d) => d.version !== undefined && d.version !== null)
    .map((d) => ({
      organization: d.organization,
      featureId: d.featureId,
      version: d.version as number,
    }));
}

// True if another revision has a committed "lock other drafts" schedule blocking
// sibling publishes. Only applies once the schedule is committed and no longer
// awaiting approval — status "approved" (approval flow) or "draft" (no-approval
// flow); "pending-review"/"changes-requested" don't freeze others.
export async function hasPublishLockingScheduledSibling(
  organization: string,
  featureId: string,
  excludeVersion: number,
): Promise<boolean> {
  const doc = await FeatureRevisionModel.findOne({
    organization,
    featureId,
    version: { $ne: excludeVersion },
    autoPublishOnApproval: true,
    scheduledPublishLockOthers: true,
    status: { $in: ["approved", "draft"] },
  }).select("_id");
  return !!doc;
}

const PUBLISH_LOCK_CONFLICT_MESSAGE =
  "Another draft of this feature already has a scheduled publish that locks other drafts. Cancel it before scheduling another.";

// Reject arming a second "lock other drafts" schedule on a feature — two would
// mutually block each other at fire time and hold forever. Fast pre-check for a
// clear error; the partial unique index is the atomic guard against the race.
async function assertNoConflictingPublishLock(
  organization: string,
  featureId: string,
  version: number,
) {
  const conflict = await FeatureRevisionModel.findOne({
    organization,
    featureId,
    version: { $ne: version },
    autoPublishOnApproval: true,
    scheduledPublishLockOthers: true,
    scheduledPublishAt: { $ne: null },
    status: { $in: [...ACTIVE_DRAFT_STATUSES] },
  }).select("version");
  if (conflict) {
    throw new Error(
      `Revision ${conflict.version} already has a scheduled publish that locks other drafts. Cancel it before scheduling another.`,
    );
  }
}

// True for the duplicate-key error from the lock-others partial unique index —
// i.e. a concurrent arming request won the race for this feature's lock.
function isPublishLockIndexConflict(e: unknown): boolean {
  return isDuplicateKeyErrorForIndex(e, PUBLISH_LOCK_OTHERS_INDEX);
}

// Cancel pending schedules across a feature's revisions (e.g. on archive).
// Disarms and clears schedule/locks; safe to call when none are pending.
// Logs a cancellation against each affected revision so the timeline reflects it.
// find→updateMany isn't atomic: a schedule armed between the two is still cleared
// (same filter) but won't get a timeline entry. Accepted — log completeness only.
export async function cancelScheduledPublishesForFeature(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureId: string,
) {
  const affected = await FeatureRevisionModel.find({
    organization,
    featureId,
    autoPublishOnApproval: true,
    scheduledPublishAt: { $exists: true, $ne: null },
  }).select("version");

  if (!affected.length) return;

  await FeatureRevisionModel.updateMany(
    {
      organization,
      featureId,
      autoPublishOnApproval: true,
      scheduledPublishAt: { $exists: true, $ne: null },
    },
    {
      $set: { autoPublishOnApproval: false, dateUpdated: new Date() },
      $unset: { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 },
    },
  );

  for (const doc of affected) {
    logScheduledPublishChange(
      context,
      { featureId, version: doc.version },
      { action: "cancel scheduled publish" },
    );
  }
}

// Compare-and-swap update: read `guardFields`, derive an update from the
// current doc, then write only if those fields are unchanged — retrying on a
// lost race. `build` returning null aborts. Lets concurrent reviewers reconcile
// shared fields without an aggregation-pipeline update (DocumentDB/Cosmos reject
// those).
//
// Feature revisions are addressed by `{organization, featureId, version}` rather
// than a single id, which is why this doesn't go through `BaseModel.updateWithCas`.
// Exported for its own tests.
export async function casUpdate(
  filter: mongoose.FilterQuery<FeatureRevisionInterface>,
  guardFields: (keyof FeatureRevisionInterface)[],
  build: (
    current: Partial<FeatureRevisionInterface>,
  ) =>
    | mongoose.UpdateQuery<FeatureRevisionInterface>
    | null
    | Promise<mongoose.UpdateQuery<FeatureRevisionInterface> | null>,
  maxAttempts = 5,
): Promise<"applied" | "aborted" | "exhausted"> {
  const projection = Object.fromEntries(guardFields.map((f) => [f, 1]));
  const outcome = await runCasLoop<
    Partial<FeatureRevisionInterface>,
    mongoose.UpdateQuery<FeatureRevisionInterface>,
    void
  >({
    alsoGuard: guardFields.map(String),
    maxAttempts,
    read: async () => {
      // Guard fields ONLY — `applyRevisionPublishClaim` lists an immutable field
      // purely to have it fetched, which relies on this projection.
      const current = await FeatureRevisionModel.findOne(
        filter,
        projection,
      ).lean<Partial<FeatureRevisionInterface> | null>();
      return current ? { snapshot: current, observed: current } : null;
    },
    compute: build,
    write: async (update, guard) => {
      const res = await FeatureRevisionModel.updateOne(
        { ...filter, ...guard },
        update,
      );
      return res.matchedCount > 0
        ? { applied: true, result: undefined }
        : { applied: false };
    },
  });
  // A missing revision is an abort to this caller; the enum's `not-found` only
  // exists for callers that tell the two apart.
  return outcome.status === "applied"
    ? "applied"
    : outcome.status === "exhausted"
      ? "exhausted"
      : "aborted";
}

// Verdicts given before a new review cycle or a content edit: kept, so they
// stay attributable, but no longer counted.
function staleVerdicts(
  reviews: FeatureRevisionInterface["reviews"],
): NonNullable<FeatureRevisionInterface["reviews"]> {
  return (reviews ?? []).map((r) => ({
    ...r,
    status:
      r.status === "approved"
        ? ("approved-stale" as const)
        : r.status === "changes-requested"
          ? ("changes-requested-stale" as const)
          : r.status,
  }));
}

// This engine stores a verdict's STATUS directly, and carries stale ones alongside
// active ones; the shared precedence rule takes only what still stands.
function standingVerdicts(
  reviews: readonly { status?: string }[],
): ("approved" | "changes-requested")[] {
  return reviews.flatMap((r) =>
    r.status === "approved"
      ? (["approved"] as const)
      : r.status === "changes-requested"
        ? (["changes-requested"] as const)
        : [],
  );
}

export async function submitReviewAndComments(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
  reviewSubmittedType: ReviewSubmittedType,
  comment?: string,
  // Current live feature version, captured on approval so we can later detect
  // when an approval has gone stale (live advanced past the approved point).
  liveVersion?: number,
  // Whether this feature's review setting forbids contributors from approving.
  // Resolved by the caller (it needs the feature); re-APPLIED here against the
  // row this write is conditioned on, because an edit can land a new contributor
  // between the caller's check and this write. Mirrors the generic `addReview`.
  blockSelfApproval?: boolean,
  anchor?: ReviewAnchor | null,
): Promise<{ applied: boolean; logId?: string }> {
  assertAnchorFor(anchor, "feature");
  assertReaction(anchor, reviewSubmittedType === "Comment", comment ?? "");
  const action = reviewSubmittedType;

  const filter = {
    organization: revision.organization,
    featureId: revision.featureId,
    version: revision.version,
  };
  // Both filters below carry the review cycle the CALLER read, not just the
  // status: recall-then-resubmit puts the row back at `pending-review`, so a
  // status-only filter would let a verdict aimed at the retracted cycle approve
  // content nobody reviewed — and fire auto-publish on it. Revisions predating
  // the field read as cycle 0, which matches a caller that also read 0.
  const cycleGuard =
    reviewCycleOf(revision) === 0 ? { $in: [0, null] } : revision.reviewCycle;

  // Bake this reviewer's verdict into the revision's `reviews` array so
  // consumers (custom hooks, API) don't have to replay the log. Plain
  // comments don't carry a verdict; system/anonymous users are skipped.
  const verdict =
    reviewSubmittedType === "Approved"
      ? ("approved" as const)
      : reviewSubmittedType === "Requested Changes"
        ? ("changes-requested" as const)
        : null;
  const reviewerKey = eventUserIdentity(user);
  const newReview: RevisionReview | null =
    verdict !== null && reviewerKey !== null
      ? { userId: reviewerKey, user, status: verdict, timestamp: new Date() }
      : null;

  // `status` aggregates ALL standing verdicts — one reviewer's approval must
  // not override another reviewer's active changes-requested. Stale verdicts
  // don't count, and comments never change the status.
  if (newReview !== null) {
    // ONE write: the verdict and the status it implies, together, so a stored
    // verdict can never sit under a status that doesn't reflect it. The whole
    // array is `$set` rather than `$pull`+`$push` — Mongo cannot do both to one
    // field in a single update, and the pair is not atomic across two.
    // `cycleFilter` pins the review cycle and the open statuses, so a recall or
    // a publish landing mid-request takes the write out of the running.
    const cycleFilter = {
      ...filter,
      status: { $in: [...REVIEW_CYCLE_STATUSES] },
      reviewCycle: cycleGuard,
    };
    const outcome = await casUpdate(
      cycleFilter,
      ["reviews", "status", "reviewCycle", "contributors", "editorKeys"],
      async (current) => {
        // Re-asked on every retry: the re-read row may have crossed a recall
        // AND a resubmit since the first attempt.
        if (
          !(REVIEW_CYCLE_STATUSES as readonly string[]).includes(
            current.status ?? "",
          ) ||
          !isSameReviewCycle(current, revision)
        ) {
          return null;
        }

        // Against the row this write is conditioned on, not the caller's stale
        // copy (see the `blockSelfApproval` param). A key acting as itself never
        // rules on a draft it edited in either mode.
        const contributed = (current.contributors ?? []).includes(
          newReview.userId,
        );
        const key = context.keyActingAsItself;
        if (key && (contributed || (current.editorKeys ?? []).includes(key))) {
          throw new Error("Cannot submit a review on a draft you created");
        }
        if (contributed && verdict === "approved" && blockSelfApproval) {
          throw new Error("You cannot approve a draft you contributed to.");
        }

        // Legacy revisions kept verdicts only in the log. Self-heal from it — the
        // CAS guard on `reviews` is what stops a concurrent first-verdict being
        // clobbered, so no separate "still absent" condition is needed.
        const base =
          current.reviews ?? (await getActiveReviewsFromLog(context, revision));
        const reviews = [
          ...base.filter((r) => r.userId !== newReview.userId),
          newReview,
        ];
        const status = statusFromStandingVerdicts(
          standingVerdicts(reviews),
          "pending-review",
        );

        return {
          $set: {
            reviews,
            status,
            ...(status === "approved" && liveVersion !== undefined
              ? { approvedBaseVersion: liveVersion }
              : {}),
            datePublished: null,
            dateUpdated: new Date(),
          },
        };
      },
    );

    if (outcome !== "applied") {
      if (outcome === "exhausted") {
        logger.warn(
          `submitReviewAndComments: verdict write exhausted retries for ${revision.featureId}#${revision.version}`,
        );
      }
      return { applied: false };
    }
  } else if (verdict !== null) {
    // Verdict from a user without a stable reviewer key (e.g. system events)
    // can't be baked into `reviews`; fall back to latest-verdict-wins.
    const status = verdict === "approved" ? "approved" : "changes-requested";
    await FeatureRevisionModel.updateOne(filter, {
      $set: {
        status,
        datePublished: null,
        dateUpdated: new Date(),
        ...(status === "approved" && liveVersion !== undefined
          ? { approvedBaseVersion: liveVersion }
          : {}),
      },
    });
  }
  // Plain comment (verdict === null): don't touch the revision. It's logged as
  // its own entry below; bumping `dateUpdated` would falsely signal a content
  // change to the rebase guard (expectedDraftDateUpdated) and "last modified" UI.

  // A changes-requested verdict cancels any pending schedule so it can't fire on
  // a stale approval. Gate the clear on the schedule still being set so concurrent
  // changes-requested verdicts don't each log a duplicate cancellation — only the
  // writer that actually clears it (modifiedCount > 0) logs.
  //
  // `status` and `reviewCycle` ride the filter too: this cleanup is authorized
  // by the decision above, which read both — a newer approval landing in the
  // window moves `status` while leaving the schedule alone, and must make this
  // miss rather than clear an approved revision's schedule. The generic twin
  // guards the same way.
  if (verdict === "changes-requested") {
    const res = await FeatureRevisionModel.updateOne(
      {
        ...filter,
        scheduledPublishAt: { $exists: true, $ne: null },
        status: "changes-requested",
        ...(reviewCycleOf(revision) === 0
          ? { reviewCycle: { $in: [0, null] } }
          : { reviewCycle: revision.reviewCycle }),
      },
      {
        $set: { autoPublishOnApproval: false, dateUpdated: new Date() },
        $unset: { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 },
      },
    );
    if (res.modifiedCount > 0) {
      logScheduledPublishChange(context, revision, {
        action: "cancel scheduled publish",
      });
    }
  }

  // Awaited: callers read the entry (e.g. to edit a comment) once this returns.
  const logId = context.models.featureRevisionLogs.newId();
  await context.models.featureRevisionLogs
    .create({
      id: logId,
      featureId: revision.featureId,
      version: revision.version,
      action,
      subject: "",
      user,
      // A verdict records its review cycle: an edit can start a new one
      // without a log entry of its own.
      value: JSON.stringify({
        ...(comment ? { comment } : {}),
        ...(verdict ? { reviewCycle: reviewCycleOf(revision) } : {}),
      }),
      ...(anchor ? { anchor } : {}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  touchFeatureRevisionActivity(revision).catch((e) =>
    logger.error(e, "Error recording review activity"),
  );
  return { applied: true, logId };
}

// Retract a review request: pending-review / changes-requested / approved back
// to draft. Callers gate on canEditFeatureDrafts (any draft manager, not just
// the requester), matching request-review. Log entries are preserved.
export async function recallReview(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
) {
  const allowed = ["pending-review", "changes-requested", "approved"] as const;
  if (!(allowed as readonly string[]).includes(revision.status)) {
    throw new Error(
      `Can only recall a review on a pending-review, changes-requested, or approved draft (status is "${revision.status}")`,
    );
  }

  // Guard on status so a concurrent publish cannot be demoted back to draft.
  const { matchedCount } = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: { $in: [...allowed] },
    },
    {
      // Recalling restarts the review lifecycle: verdicts go stale and any
      // auto/deferred publish is disarmed (re-specified on the next Request
      // Review).
      $set: {
        status: "draft",
        dateUpdated: new Date(),
        lastActivityAt: new Date(),
        reviewRequestedAt: null,
        reviews: staleVerdicts(revision.reviews),
        autoPublishOnApproval: false,
      },
      // Atomic increment — see markRevisionAsReviewRequested.
      $inc: { reviewCycle: 1 },
      $unset: {
        approvedBaseVersion: 1,
        autoPublishEnabledBy: 1,
        ...SCHEDULED_PUBLISH_UNSET,
      },
    },
  );
  if (!matchedCount) {
    throw new Error(
      "This revision is no longer in review — it was published or discarded while the request was in flight.",
    );
  }

  context.models.featureRevisionLogs
    .dangerousCreateBypassPermission({
      featureId: revision.featureId,
      version: revision.version,
      action: "Recall Review",
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog for recallReview");
    });

  // Recall disarms any pending schedule — record the cancellation in the timeline.
  if ((revision.scheduledPublishAt ?? null) !== null) {
    logScheduledPublishChange(context, revision, {
      action: "cancel scheduled publish",
    });
  }
}

// Replay the review lifecycle from the merged log to find each reviewer's
// active verdict. `Review Requested` / `Recall Review` / `reopen` start a new
// cycle (clearing all verdicts); `Undo Review` removes that reviewer's verdict;
// a resolved change request folds as in foldVerdict.
// Returns entries in the baked `reviews` shape so callers can use it as a
// drop-in fallback for revisions that predate the denormalized field.
export function activeReviewsFromLog(
  entries: {
    action: string;
    user: EventUser;
    timestamp: Date;
    value?: string;
  }[],
): RevisionReview[] {
  const sorted = [...entries].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
  );
  const byReviewer = new Map<string, RevisionReview>();
  for (const entry of sorted) {
    if (
      entry.action === "Review Requested" ||
      entry.action === "Recall Review" ||
      entry.action === "reopen"
    ) {
      byReviewer.clear();
      continue;
    }
    const key = eventUserIdentity(entry.user);
    if (key === null) continue;
    if (isResolvedChangeRequest(entry)) {
      if (byReviewer.get(key)?.status !== "changes-requested") {
        byReviewer.delete(key);
      }
      continue;
    }
    if (entry.action === "Approved" || entry.action === "Requested Changes") {
      byReviewer.set(key, {
        userId: key,
        user: entry.user,
        status: entry.action === "Approved" ? "approved" : "changes-requested",
        timestamp: entry.timestamp,
      });
    } else if (entry.action === "Undo Review") {
      byReviewer.delete(key);
    }
  }
  return Array.from(byReviewer.values());
}

// Reconstruct active reviewer verdicts by merging the legacy inline log with
// the dedicated log collection and replaying the review lifecycle. Used as a
// fallback for revisions created before the baked `reviews` field existed —
// prefer `revision.reviews` when defined.
export async function getActiveReviewsFromLog(
  context: ReqContext | ApiReqContext,
  revision: Pick<
    FeatureRevisionInterface,
    "organization" | "featureId" | "version"
  >,
): Promise<RevisionReview[]> {
  const docWithLog = await FeatureRevisionModel.findOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
    },
    { log: 1 },
  );
  const modernLogs =
    await context.models.featureRevisionLogs.getAllByFeatureIdAndVersion({
      featureId: revision.featureId,
      version: revision.version,
    });
  return activeReviewsFromLog([
    ...(docWithLog?.log ?? []).map((entry) => ({
      action: entry.action,
      user: entry.user,
      timestamp: new Date(entry.timestamp),
    })),
    ...modernLogs.map((entry) => ({
      action: entry.action,
      user: entry.user,
      timestamp: new Date(entry.dateCreated),
      value: entry.value,
    })),
  ]);
}

// Reviewer retracts their own verdict. Rather than blanket-reverting to
// pending-review, rewind to the state implied by the *remaining* active
// verdicts: any outstanding Requested Changes → changes-requested, else any
// outstanding Approved → approved, else pending-review. Review comments
// remain in the log.
export async function undoReview(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
  // Withdraws only the verdict given then, not one given since.
  { verdictAt }: { verdictAt?: Date } = {},
) {
  const allowed = ["approved", "changes-requested"] as const;
  if (!(allowed as readonly string[]).includes(revision.status)) {
    throw new Error(
      `Can only undo a review on an approved or changes-requested draft (status is "${revision.status}")`,
    );
  }

  const retractingKey = eventUserIdentity(user);
  // Keyless callers (e.g. system events) never hold a baked verdict to undo.
  if (retractingKey === null) {
    throw new Error("You have no active review verdict to undo");
  }

  const filter = {
    organization: revision.organization,
    featureId: revision.featureId,
    version: revision.version,
  };

  // Rewind to the state implied by the *remaining* verdicts, CAS-guarded on
  // `reviews`+`status` so a verdict another reviewer landed concurrently isn't
  // clobbered by the wholesale rewrite. Modern revisions store verdicts in
  // `reviews`; legacy ones only in the log (the helper guards on the field's
  // continued absence so we self-heal from the log just once).
  let resolved: "approved" | "changes-requested" | "pending-review" | null =
    null;
  // The retracted verdict, for the notification. Set inside the CAS closure.
  const withdrawn: { verdict: { status: string; timestamp: Date } | null } = {
    verdict: null,
  };
  const outcome = await casUpdate(
    filter,
    ["reviews", "status", "reviewCycle"],
    async (current) => {
      // Pinned to the cycle the caller read, symmetric with the verdict guard
      // in `submitReviewAndComments`: a retraction crossing a recall/resubmit
      // removes a verdict from a cycle this reviewer never saw — and dropping a
      // `changes-requested` can resolve the revision to `approved` and fire
      // auto-publish on changes nobody cleared.
      if (!isSameReviewCycle(current, revision)) {
        throw new Error(reviewCycleSupersededMessage("retraction"));
      }
      if (!(allowed as readonly string[]).includes(current.status ?? "")) {
        throw new Error(
          `Can only undo a review on an approved or changes-requested draft (status is "${current.status}")`,
        );
      }
      const activeReviews =
        current.reviews ?? (await getActiveReviewsFromLog(context, revision));
      // Only a reviewer with an active verdict can undo one — otherwise we'd
      // write a phantom "Undo Review" entry and bump dateUpdated for nothing.
      const mine = activeReviews.find(
        (r) =>
          r.userId === retractingKey &&
          (r.status === "approved" || r.status === "changes-requested"),
      );
      if (!mine) {
        throw new Error("You have no active review verdict to undo");
      }
      if (
        verdictAt &&
        new Date(mine.timestamp).getTime() !== new Date(verdictAt).getTime()
      ) {
        throw new Error(
          "You reviewed this draft again in the meantime, so your latest review still counts",
        );
      }
      const remaining = activeReviews.filter((r) => r !== mine);
      withdrawn.verdict = {
        status: mine.status,
        timestamp: new Date(mine.timestamp),
      };
      resolved = statusFromStandingVerdicts(
        standingVerdicts(remaining),
        "pending-review",
      );
      return {
        // Writing `remaining` wholesale (rather than $pull) also self-heals
        // legacy revisions whose verdicts only existed in the log.
        $set: { status: resolved, dateUpdated: new Date(), reviews: remaining },
        // An approval that still stands keeps its recorded base version.
        ...(resolved === "approved"
          ? {}
          : { $unset: { approvedBaseVersion: 1 } }),
      };
    },
  );
  if (outcome === "aborted") {
    throw new Error("Could not find feature revision");
  }
  if (outcome === "exhausted" || resolved === null) {
    throw new Error(
      "Could not undo review due to a concurrent update. Please retry.",
    );
  }
  const status = resolved;
  if (status !== revision.status) {
    await recountReviewBadges(context, revision);
  }

  context.models.featureRevisionLogs
    .dangerousCreateBypassPermission({
      featureId: revision.featureId,
      version: revision.version,
      action: "Undo Review",
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog for undoReview");
    });

  const retracted = withdrawn.verdict;
  const previousDecision =
    retracted?.status === "approved"
      ? ("approve" as const)
      : retracted?.status === "changes-requested"
        ? ("request-changes" as const)
        : null;

  // The resolved status lets callers trigger auto-publish when undoing a
  // "changes-requested" verdict flips the revision to "approved".
  return { status, previousDecision };
}

// Reopen a discarded revision as a plain draft. Any prior review state is
// intentionally not restored — the draft must go back through review.
export async function reopenRevision(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
) {
  if (revision.status !== "discarded") {
    throw new Error(`Can only reopen discarded revisions`);
  }

  // `status` rides the FILTER, not just the check above: that check read the
  // caller's copy, and an unconditioned write would demote a concurrently
  // published revision back to `draft`. Mirrors the generic reopen's CAS.
  const reopened = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      status: "discarded",
    },
    {
      // Reopening starts the review lifecycle over — verdicts go stale, and
      // the recorded approval point and auto-publish opt-in are cleared so a
      // stale approval can't carry over (mirrors recallReview).
      $set: {
        status: "draft",
        dateUpdated: new Date(),
        reviews: staleVerdicts(revision.reviews),
        autoPublishOnApproval: false,
      },
      // Atomic increment — see markRevisionAsReviewRequested.
      $inc: { reviewCycle: 1 },
      $unset: {
        approvedBaseVersion: 1,
        autoPublishEnabledBy: 1,
        ...SCHEDULED_PUBLISH_UNSET,
      },
    },
  );
  if (!reopened.matchedCount) {
    throw new ConflictError(
      `Revision ${revision.version} of "${revision.featureId}" is no longer discarded; reload and try again`,
    );
  }

  // Fire and forget — callers don't depend on the log entry being there
  context.models.featureRevisionLogs
    .dangerousCreateBypassPermission({
      featureId: revision.featureId,
      version: revision.version,
      action: "reopen",
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  // Sync linkages — the reopened revision's rules count as "open drafts" again.
  await syncLinkagesAfterDraftWrite(
    context,
    revision,
    [revision.rules],
    "reopenRevision",
  );
}

export async function discardRevision(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
  user: EventUser,
  // The parent feature's current version, or null when the caller can't have
  // published this revision.
  liveVersion: number | null,
) {
  if (revision.status === "published" || revision.status === "discarded") {
    throw new Error(`Can not discard ${revision.status} revisions`);
  }

  if (liveVersion !== null && revision.version === liveVersion) {
    throw new Error(
      "This revision is the live version of the Feature Flag, so it cannot be discarded. An earlier publish updated the Feature Flag without marking this revision published — publish it again to reconcile.",
    );
  }

  // Pinned to the exact row the caller read; a status predicate is not enough.
  // A revision discarded, REOPENED, and re-armed is back in the same status, so
  // a stale discard still in flight would land and scrub the new schedule.
  // `dateUpdated` moves on every one of those steps.
  const discarded = await FeatureRevisionModel.updateOne(
    {
      organization: revision.organization,
      featureId: revision.featureId,
      version: revision.version,
      dateUpdated:
        revision.dateUpdated === undefined
          ? { $exists: false }
          : revision.dateUpdated,
    },
    {
      // Discarding a revision also disarms auto-publish so the dead revision
      // doesn't surface as armed via the API (mirrors recallReview/reopenRevision).
      $set: {
        status: "discarded",
        dateUpdated: new Date(),
        autoPublishOnApproval: false,
      },
      $unset: { ...SCHEDULED_PUBLISH_UNSET, autoPublishEnabledBy: 1 },
    },
  );

  if (!discarded.matchedCount) {
    throw new ConflictError(
      `Revision ${revision.version} of "${revision.featureId}" changed since it was read; reload and try again`,
    );
  }

  // Fire and forget - no route that discards the revision expects the log to be there immediately
  context.models.featureRevisionLogs
    .dangerousCreateBypassPermission({
      featureId: revision.featureId,
      version: revision.version,
      action: "discard",
      subject: "",
      user,
      value: JSON.stringify({}),
    })
    .catch((e) => {
      logger.error(e, "Error creating revisionlog");
    });

  // Sync linkages — the discarded revision's rules no longer count as "open drafts".
  await syncLinkagesAfterDraftWrite(
    context,
    revision,
    [revision.rules],
    "discardRevision",
  );
}

export async function getFeatureRevisionsByFeatureIds(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureIds: string[],
  // Map of featureId -> parent feature. Drives env applicability filtering
  // and v2 inheritance expansion per revision so a feature scoped to a
  // project that excludes some envs doesn't surface dead rules in those envs.
  featuresByFeatureId: Record<string, RevisionFeatureContext | undefined>,
): Promise<Record<string, FeatureRevisionInterface[]>> {
  const revisionsByFeatureId: Record<string, FeatureRevisionInterface[]> = {};

  if (featureIds.length) {
    const revisions = await FeatureRevisionModel.find({
      organization,
      status: { $in: ACTIVE_DRAFT_STATUSES },
      featureId: { $in: featureIds },
    })
      // Uncapped: a shared cap starves some flags of the draft holding their
      // rule. The log is the one field large enough to leave behind.
      .select("-log")
      .sort({ version: -1 });
    revisions.forEach((revision) => {
      const featureId = revision.featureId;
      revisionsByFeatureId[featureId] = revisionsByFeatureId[featureId] || [];
      revisionsByFeatureId[featureId].push(
        toInterface(revision, context, featuresByFeatureId[featureId]),
      );
    });
  }

  return revisionsByFeatureId;
}

// Matches both stored rule shapes: the flat list and the legacy per-environment map.
export async function getNewestDiscardedRevisionWithExperimentRule(
  context: ReqContext | ApiReqContext,
  feature: FeatureInterface,
  experimentId: string,
): Promise<FeatureRevisionInterface | null> {
  const ruleMatch = { $elemMatch: { type: "experiment-ref", experimentId } };
  const doc = await FeatureRevisionModel.findOne({
    organization: context.org.id,
    featureId: feature.id,
    status: "discarded",
    $or: [
      { rules: ruleMatch },
      ...context.environments.map((env) => ({ [`rules.${env}`]: ruleMatch })),
    ],
  })
    .select("-log")
    .sort({ version: -1 });
  return doc ? toInterface(doc, context, feature) : null;
}

// Staged targeting metadata for every active draft of the given features.
// Lean, unlike getFeatureRevisionsByFeatureIds.
export async function getActiveDraftMetadataByFeatureIds(
  organization: string,
  featureIds: string[],
): Promise<Record<string, Array<RevisionMetadata | undefined>>> {
  const metadataByFeatureId: Record<
    string,
    Array<RevisionMetadata | undefined>
  > = {};

  if (featureIds.length) {
    const revisions = await FeatureRevisionModel.find({
      organization,
      status: { $in: ACTIVE_DRAFT_STATUSES },
      featureId: { $in: featureIds },
    })
      .select("featureId metadata")
      .lean();
    revisions.forEach((revision) => {
      const featureId = revision.featureId;
      metadataByFeatureId[featureId] = metadataByFeatureId[featureId] || [];
      metadataByFeatureId[featureId].push(revision.metadata ?? undefined);
    });
  }

  return metadataByFeatureId;
}

export type DraftStatusCounts = Partial<Record<ActiveDraftStatus, number>>;

export async function getActiveDraftStates(
  orgId: string,
  featureIds?: string[],
): Promise<Record<string, DraftStatusCounts>> {
  const q: Record<string, unknown> = {
    organization: orgId,
    status: { $in: ACTIVE_DRAFT_STATUSES },
  };
  if (featureIds && featureIds.length > 0) {
    q.featureId = { $in: featureIds };
  }
  const docs = await FeatureRevisionModel.find(q, {
    featureId: 1,
    status: 1,
    _id: 0,
  });

  const result: Record<string, DraftStatusCounts> = {};
  for (const doc of docs) {
    const fid = doc.featureId;
    const status = doc.status as ActiveDraftStatus;
    if (!result[fid]) result[fid] = {};
    result[fid][status] = (result[fid][status] ?? 0) + 1;
  }
  return result;
}

// Each flag's most recent active draft date
export async function getActiveDraftDates(
  orgId: string,
  featureIds?: string[],
): Promise<Map<string, Date>> {
  const docs = await FeatureRevisionModel.find(
    {
      organization: orgId,
      status: { $in: ACTIVE_DRAFT_STATUSES },
      ...(featureIds ? { featureId: { $in: featureIds } } : {}),
    },
    { featureId: 1, dateUpdated: 1, _id: 0 },
  ).lean();
  const dates = new Map<string, Date>();
  for (const { featureId, dateUpdated } of docs) {
    const date = new Date(dateUpdated ?? 0);
    const existing = dates.get(featureId);
    if (!existing || date > existing) dates.set(featureId, date);
  }
  return dates;
}

/**
 * Remove a revision its own creator is compensating away: the landing's guarded
 * write lost the CAS race, so nothing landed and the record must not survive as
 * published history. Keyed by exact identity; only called by the flow that just
 * created the revision. Its log rows go with it — a later revision REUSES the
 * freed version number and would otherwise adopt this landing's history.
 * With `writtenDateUpdated`, deletes only an unpublished revision nothing but
 * the caller has written since; false means someone else's write landed.
 */
export async function deleteRevisionForFailedLanding(
  context: ReqContext | ApiReqContext,
  organization: string,
  featureId: string,
  version: number,
  writtenDateUpdated?: Date,
): Promise<boolean> {
  const { deletedCount } = await FeatureRevisionModel.deleteOne({
    organization,
    featureId,
    version,
    ...(writtenDateUpdated
      ? { dateUpdated: writtenDateUpdated, status: { $ne: "published" } }
      : {}),
  });
  if (!deletedCount) return false;
  await context.models.featureRevisionLogs.deleteAllByFeatureIdAndVersion(
    featureId,
    version,
  );
  return true;
}

// Stored shape, read past mongoose: the interface is env-filtered and
// inheritance-expanded, so it cannot be written back as the pre-image.
export type RevisionSnapshot = Record<string, unknown> & { dateUpdated?: Date };

export async function getRevisionSnapshot(
  organization: string,
  featureId: string,
  version: number,
): Promise<RevisionSnapshot | null> {
  return FeatureRevisionModel.collection.findOne({
    organization,
    featureId,
    version,
  });
}

// Puts a revision back exactly as it was, only while nothing but the caller has
// written it since `writtenDateUpdated`. False = someone else's edit landed.
export async function restoreRevisionSnapshot(
  snapshot: RevisionSnapshot,
  writtenDateUpdated: Date | undefined,
): Promise<boolean> {
  const { organization, featureId, version } = snapshot;
  const result = await FeatureRevisionModel.collection.replaceOne(
    {
      organization,
      featureId,
      version,
      dateUpdated: writtenDateUpdated ?? { $exists: false },
    },
    snapshot,
  );
  return result.matchedCount === 1;
}

export async function deleteAllRevisionsForFeature(
  organization: string,
  featureId: string,
) {
  await FeatureRevisionModel.deleteMany({
    organization,
    featureId,
  });
}

export async function cleanUpPreviousRevisions(
  organization: string,
  featureId: string,
  date: Date,
) {
  await FeatureRevisionModel.deleteMany({
    organization,
    featureId,
    dateCreated: {
      $lt: date,
    },
  });
}

export async function getFeatureRevisionsByFeaturesCurrentVersion(
  context: ReqContext | ApiReqContext,
  features: FeatureInterface[],
): Promise<FeatureRevisionInterface[] | null> {
  if (features.length === 0) return null;
  const docs = await FeatureRevisionModel.find({
    $or: features.map((f) => ({
      featureId: f.id,
      organization: f.organization,
      version: f.version,
    })),
  }).select("-log"); // Remove the log when fetching all revisions since it can be large to send over the network

  const featureById: Record<string, FeatureInterface> = Object.fromEntries(
    features.map((f) => [f.id, f]),
  );
  return docs.map((m) => toInterface(m, context, featureById[m.featureId]));
}

// ---------------------------------------------------------------------------
// Ramp schedule hook registry
//
// Services that need to react to revision publish/discard events register
// their handlers here at startup. Using a registry pattern avoids circular
// module dependencies between FeatureRevisionModel and services/rampSchedule.
// ---------------------------------------------------------------------------

type RevisionHook = (
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
) => Promise<void>;

let _onRevisionPublishedHook: RevisionHook | null = null;

export function registerRevisionPublishedHook(hook: RevisionHook): void {
  _onRevisionPublishedHook = hook;
}

export async function dispatchRevisionPublishedHook(
  context: ReqContext | ApiReqContext,
  revision: FeatureRevisionInterface,
): Promise<void> {
  if (!_onRevisionPublishedHook) return;
  try {
    await _onRevisionPublishedHook(context, revision);
  } catch (e) {
    logger.error(e, "Error in revision published ramp hook");
  }
}

// Mark a revision as pending-parent so it waits for its sibling approval revision.
// Used by the ramp service when creating multi-target approval-gated steps.
export async function markRevisionAsPendingParent(
  organization: string,
  featureId: string,
  version: number,
): Promise<void> {
  await FeatureRevisionModel.updateOne(
    { organization, featureId, version },
    { $set: { status: "pending-parent" } },
  );
}
