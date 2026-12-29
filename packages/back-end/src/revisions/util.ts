import { projectScopeChanged, type ProjectScoped } from "shared/permissions";
import { applyPatch } from "fast-json-patch";
import type { Operation } from "fast-json-patch";
import { cloneDeep, isEqual } from "lodash";
import {
  JsonPatchOperation,
  Revision,
  RevisionTargetType,
  landedOps,
  normalizeProposedChanges,
} from "shared/enterprise";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { BadRequestError } from "back-end/src/util/errors";
import { displayEntityName } from "back-end/src/revisions/entityNames";
import { getAdapter } from "back-end/src/revisions/index";
import { advanceAuthorityOnRow } from "back-end/src/revisions/revisionAuthority";
import { verifyRevertedFrom } from "back-end/src/revisions/revertPurity";
import type { EntityRevisionAdapter } from "back-end/src/revisions/EntityRevisionAdapter";

// Apply a set of JSON Patch ops to a snapshot, returning a new object.
//
// Clones with lodash `cloneDeep` (which preserves Date instances) and lets
// applyPatch mutate that throwaway copy in place (mutateDocument = true).
// Passing mutateDocument = false would make fast-json-patch internally
// JSON-clone the input, converting Date fields (e.g. dateCreated/dateUpdated on
// a saved-group snapshot) into ISO strings and breaking downstream serializers
// that call `.toISOString()`.
export function applyPatchToSnapshot<T extends object>(
  snapshot: T,
  proposedChanges: JsonPatchOperation[] | unknown,
): T {
  const ops = normalizeProposedChanges(proposedChanges);
  if (ops.length === 0) return snapshot;
  return applyPatch(cloneDeep(snapshot), ops as Operation[], false, true)
    .newDocument as T;
}

// Another draft's "lock other drafts" schedule holds back direct landings from
// anyone who can't bypass approval.
export async function assertNoLockingScheduledDraft(
  context: ReqContext | ApiReqContext,
  target: Pick<Revision["target"], "type" | "id">,
): Promise<void> {
  if (
    await context.models.revisions.hasPublishLockingScheduledSibling(target, "")
  ) {
    throw new BadRequestError(
      `Another draft of this ${displayEntityName(target.type)} has a scheduled publish that locks other drafts. Cancel that schedule to publish this change.`,
    );
  }
}

// Ensure a "live" merged revision exists representing the entity's current state.
// The first time an entity participates in the revision workflow, we backfill a
// baseline revision so the history view has a starting point. No-op if any
// revisions already exist for this target.
//
// Callers must already have verified that the current user may bring the entity
// into being; this write is not separately gated (see the note below).
export async function ensureLiveRevisionExists(
  context: ReqContext | ApiReqContext,
  entityType: RevisionTargetType,
  entity: Record<string, unknown> & {
    id: string;
    owner?: string;
    dateCreated?: Date;
  },
): Promise<void> {
  const alreadyExists = await context.models.revisions.hasAnyByTarget(
    entityType,
    entity.id,
  );
  if (alreadyExists) return;

  const authorId = entity.owner || context.actorId;
  const snapshot = getAdapter(entityType).buildSnapshot(entity);

  // Wrapped in createWithVersionRetry so that two concurrent backfill calls
  // (e.g. two users editing the same untracked entity at the same time) don't
  // collide on the unique (target.type, target.id, version) index.
  //
  // Permission-bypassed on purpose: this records live state that already exists,
  // and whoever brought the entity into being was already authorized. Re-gating
  // it as an authored revision would demand draft or publish authority from a
  // creator who needs neither. The retry wrapper is applied here, so bypassing
  // `create`'s own wrapper costs nothing.
  await context.models.revisions.createWithVersionRetry(() =>
    context.models.revisions.dangerousCreateBypassPermission({
      authorId,
      target: {
        type: entityType,
        id: entity.id,
        snapshot,
        proposedChanges: [] as JsonPatchOperation[],
      },
      status: "merged",
      resolution: {
        action: "merged",
        userId: authorId,
        dateCreated: entity.dateCreated || new Date(),
      },
      activityLog: [],
      reviews: [],
    } as unknown as Parameters<
      typeof context.models.revisions.dangerousCreateBypassPermission
    >[0]),
  );
}

/**
 * Check whether the approval-flow revision workflow is required for the given
 * entity type in this org. Delegates to the entity adapter so entity-specific
 * settings stay in one place.
 */
export function isRevisionRequired(
  context: ReqContext | ApiReqContext,
  resourceType: RevisionTargetType,
  _resourceId: string,
): boolean {
  return getAdapter(resourceType).isRevisionRequired(context);
}

// Compute the desired final state for a merge by layering the revision's
// proposed changes on top of the LIVE entity (not the baseline snapshot).
//
// Why on top of live: applying ops to the baseline produces a fully
// materialised object containing every baseline-known field at its baseline
// value. If a field was changed out-of-band between snapshot time and merge
// time, that drift would be quietly overwritten with the baseline value
// during the merge, even though the revision never proposed to change it.
// Applying ops to live preserves out-of-band changes to fields the revision
// did not touch.
//
// Only the ops `landedOps` keeps are applied.
export function buildMergeDesiredState<T extends Record<string, unknown>>(
  liveEntity: T,
  baseSnapshot: Record<string, unknown>,
  proposedChanges: JsonPatchOperation[] | unknown,
  updatableFields: ReadonlySet<string>,
): T {
  return applyPatchToSnapshot(
    liveEntity,
    landedOps(liveEntity, baseSnapshot, proposedChanges, updatableFields),
  );
}

// Whether a merge changes the entity's project ownership. Covers both the
// scalar `project` field (features / configs / constants) and the `projects[]`
// array (saved groups), and treats a cleared field — a move to the global
// "no project" scope — as a change.
//
// Publishing an ownership change must additionally re-check manage permission
// on the destination project(s): the publish-authority check only covers the
// live (source) entity, so without this a publish-only role could launder an
// entity into a project it can't otherwise touch. Delegates to the canonical
// comparison in shared so all layers agree on what a move is.
export function ownershipChanged(
  entity: Record<string, unknown>,
  proposedEntity: Record<string, unknown>,
): boolean {
  return projectScopeChanged(
    entity as ProjectScoped,
    proposedEntity as ProjectScoped,
  );
}

// Convert a partial-update object into JSON Patch `replace` operations; nullish
// values are skipped, since they mean "no change".
//
// Always emits `replace` (not `add`) regardless of whether the path exists on
// the base: buildPatchOps has no base snapshot to distinguish present from
// absent, and our applier (`applyTopLevelPatchOps`) treats `add`/`replace`
// identically for top-level fields. Strictly per RFC 6902 an absent path wants
// `add`, but that distinction is moot for our top-level-only patches.
export function buildPatchOps(
  changes: Record<string, unknown>,
): JsonPatchOperation[] {
  // Drops `undefined` (absent) AND `null`, so this stream can't express a
  // field-clear. A path that must clear a nullable field (e.g. `schema: null` on
  // config revert) builds its patch ops directly rather than routing through here.
  return Object.entries(changes)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      // A key containing `/` would manufacture a NESTED path, and this output is
      // server-constructed — it skips `jsonPatchOperationValidator`. The authority
      // footprint drops nested paths while the publish applies them, so a caller
      // spreading a client-supplied object into `changes` would open an
      // environment-scoped-publish bypass. `/` only: `~1` unescapes to a literal
      // `/` within a single token, so both appliers still read such a path as
      // top-level and no footprint/write divergence arises.
      if (key.includes("/")) {
        throw new Error(
          `Cannot build a patch op for field "${key}": field names may not contain "/".`,
        );
      }
      return {
        op: "replace" as const,
        path: `/${key}`,
        value,
      };
    });
}

/**
 * Merge new patch operations into an existing array using an upsert-by-path strategy:
 * for each new op, replace any existing op with the same path; otherwise append.
 */
function upsertByPath(
  existing: JsonPatchOperation[],
  incoming: JsonPatchOperation[],
): JsonPatchOperation[] {
  const result = [...existing];
  for (const newOp of incoming) {
    const idx = result.findIndex((o) => o.path === newOp.path);
    if (idx >= 0) {
      result[idx] = newOp;
    } else {
      result.push(newOp);
    }
  }
  return result;
}

/**
 * Options for `createOrUpdateRevision`. All fields are optional; defaults match
 * the historical positional defaults the call site relied on.
 *
 * @property replaceChanges If true, replace proposed ops entirely instead of merging
 * @property forceCreate    If true, always create a new revision (don't update existing)
 * @property title          Optional title for the revision
 * @property comment        Optional free-form comment captured at draft creation
 * @property revertedFrom   Optional ID of the revision this is reverting; dropped
 *                          unless it is a merged revision of this entity
 * @property revisionId     Optional specific revision ID to update (instead of finding by author)
 */
// A deriver recomputes the patch from the row being written, so a CAS retry
// re-applies the intent to fresh content instead of replaying stale ops.
export type ProposedChangesInput =
  | JsonPatchOperation[]
  | ((
      existing: Revision | null,
    ) => JsonPatchOperation[] | Promise<JsonPatchOperation[]>);

export type CreateOrUpdateRevisionOptions = {
  replaceChanges?: boolean;
  forceCreate?: boolean;
  title?: string;
  comment?: string;
  revertedFrom?: string;
  revisionId?: string;
  // The caller publishes the new revision at once, so it is a direct landing.
  direct?: boolean;
};

/**
 * Create a new revision or update an existing open one for the current user.
 * Generic: works for any entity type by delegating snapshot-building to the adapter.
 */
export async function createOrUpdateRevision(
  context: ReqContext | ApiReqContext,
  entityType: RevisionTargetType,
  entity: Record<string, unknown> & { id: string },
  proposedChanges: ProposedChangesInput,
  options: CreateOrUpdateRevisionOptions = {},
): Promise<Revision> {
  const {
    replaceChanges = false,
    forceCreate = false,
    title,
    comment,
    revertedFrom,
    revisionId,
    direct,
  } = options;

  const adapter = getAdapter(entityType);
  // Asked once, on the row as read. A CAS retry re-derives without asking again.
  const validateWrite = async (row: Revision | null) => {
    if (!adapter.validateRevisionWrite) return;
    const live = adapter.buildSnapshot(entity);
    const base = (row?.target.snapshot ?? live) as Record<string, unknown>;
    const before = row
      ? applyPatchToSnapshot(base, row.target.proposedChanges)
      : live;
    const derived =
      typeof proposedChanges === "function"
        ? await proposedChanges(row)
        : proposedChanges;
    await adapter.validateRevisionWrite(context, {
      live,
      revision: row,
      direct: !row && direct,
      ...(!row && { title, comment }),
      proposed: applyPatchToSnapshot(replaceChanges ? base : before, derived),
      before,
    });
  };

  if (revisionId) {
    // Live-entity basis, matching the handlers that resolved this id: the
    // snapshot basis returns null for a moved entity, and falling through to
    // create would silently fork a new draft.
    const targetRevision =
      await context.models.revisions.getByIdReadable(revisionId);
    if (!targetRevision) {
      // An explicitly named revision that can't be resolved is an error,
      // never a new draft.
      throw new Error("Revision not found");
    }
    // Guard against cross-entity writes: a caller could pass a revisionId
    // that belongs to a different entity (same org) and we'd otherwise
    // write entity A's proposed changes into entity B's draft. Checked even
    // when forceCreate is set.
    if (
      targetRevision.target.type !== entityType ||
      targetRevision.target.id !== entity.id
    ) {
      throw new Error("Revision does not belong to the specified entity");
    }

    if (!forceCreate) {
      // A deriver's derivation and its merge with the draft's existing changes
      // both have to happen inside the CAS loop, against the row being written.
      const finalChanges =
        typeof proposedChanges === "function"
          ? async (row: Revision) => {
              const derived = await proposedChanges(row);
              return replaceChanges
                ? derived
                : upsertByPath(
                    normalizeProposedChanges(row.target.proposedChanges),
                    derived,
                  );
            }
          : replaceChanges
            ? proposedChanges
            : upsertByPath(
                normalizeProposedChanges(targetRevision.target.proposedChanges),
                proposedChanges,
              );

      await validateWrite(targetRevision);
      return context.models.revisions.updateProposedChanges(
        targetRevision.id,
        finalChanges,
        context.actorId,
        advanceAuthorityOnRow(context),
      );
    }
  }

  if (!forceCreate) {
    const existingRevision =
      await context.models.revisions.getOpenByTargetAndAuthor(
        entityType,
        entity.id,
        context.actorId,
      );
    if (existingRevision) {
      const finalChanges =
        typeof proposedChanges === "function"
          ? async (row: Revision) => {
              const derived = await proposedChanges(row);
              return replaceChanges
                ? derived
                : upsertByPath(
                    normalizeProposedChanges(row.target.proposedChanges),
                    derived,
                  );
            }
          : replaceChanges
            ? proposedChanges
            : upsertByPath(
                normalizeProposedChanges(
                  existingRevision.target.proposedChanges,
                ),
                proposedChanges,
              );

      await validateWrite(existingRevision);
      return context.models.revisions.updateProposedChanges(
        existingRevision.id,
        finalChanges,
        context.actorId,
        advanceAuthorityOnRow(context),
      );
    }
  }

  const snapshot = adapter.buildSnapshot(entity);

  await validateWrite(null);
  return context.models.revisions.createRequest({
    type: entityType,
    id: entity.id,
    snapshot,
    // Nothing to race with on a fresh draft: derive against no existing row.
    proposedChanges:
      typeof proposedChanges === "function"
        ? await proposedChanges(null)
        : proposedChanges,
    title,
    comment,
    revertedFrom: await verifyRevertedFrom(context, {
      revertedFrom,
      entityType,
      entityId: entity.id,
    }),
  });
}

// Recursively drop null/undefined-valued keys from objects (and recurse into
// arrays without dropping elements, so positions are preserved). This equates
// "key absent" with "key present but null/undefined" at every depth — the
// representation-only difference between a normalized snapshot and a live Mongo
// document. A real value → null change is still detected: the value side keeps
// the key, the null side drops it, so the two differ.
function deepOmitNullish(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepOmitNullish);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      out[k] = deepOmitNullish(v);
    }
    return out;
  }
  return value;
}

// True when the revision's base snapshot no longer matches the live entity on
// any updatable field.
//
// Both sides pass through the adapter's `buildSnapshot` before comparing. The
// stored snapshot was normalized that way at capture time, but the live
// entity comes straight from the database and can carry representation-only
// differences — explicit nulls on optional fields, leftover fields removed
// from the schema — that no API response or merge check ever surfaces.
// Comparing the raw document against the normalized snapshot makes every
// draft of such an entity read as diverged forever: rebasing cannot clear it,
// because the next snapshot is normalized again.
//
// `buildSnapshot` only strips top-level nullish keys, so nested optional-null
// shapes (e.g. a config's `schema`/`renderProjections` objects) would reopen
// the same false-positive; `deepOmitNullish` normalizes at every depth.
export function isRevisionDiverged(
  adapter: EntityRevisionAdapter,
  snapshot: Record<string, unknown>,
  entity: Record<string, unknown>,
): boolean {
  const view = (value: Record<string, unknown>) => {
    const built = adapter.buildSnapshot(value);
    return adapter.behindLiveView?.(built) ?? built;
  };
  const base = view(snapshot);
  const live = view(entity);
  return [...adapter.getUpdatableFields()].some(
    (key) => !isEqual(deepOmitNullish(base[key]), deepOmitNullish(live[key])),
  );
}

// Behind live, what lands isn't what the draft holds: live keeps what changed
// since, and history should say so. Undefined when the draft is up to date.
export function landedTarget(
  adapter: EntityRevisionAdapter,
  revision: Revision,
  entity: Record<string, unknown>,
): Pick<Revision["target"], "snapshot" | "proposedChanges"> | undefined {
  const baseSnapshot = revision.target.snapshot as Record<string, unknown>;
  if (!isRevisionDiverged(adapter, baseSnapshot, entity)) return undefined;
  return {
    snapshot: adapter.buildSnapshot(entity),
    proposedChanges: landedOps(
      entity,
      baseSnapshot,
      revision.target.proposedChanges,
      adapter.getUpdatableFields(),
    ),
  } as Pick<Revision["target"], "snapshot" | "proposedChanges">;
}
