import isEqual from "lodash/isEqual";
import {
  withoutDashboardResults,
  DASHBOARD_REVISION_FIELDS,
  DashboardInterface,
  dashboardInterface,
} from "shared/enterprise";
import type { Context } from "back-end/src/models/BaseModel";
import {
  getBackendFeatureValue,
  getTrustedOrgAttributes,
} from "back-end/src/services/growthbook";
import { BadRequestError } from "back-end/src/util/errors";
import {
  ApplyChangesResult,
  EntityRevisionAdapter,
  filterUpdatableChanges,
} from "back-end/src/revisions/EntityRevisionAdapter";

const SNAPSHOT_KEYS = Object.keys(dashboardInterface.shape);
const UPDATABLE_FIELDS: ReadonlySet<string> = new Set(
  DASHBOARD_REVISION_FIELDS,
);

// Every way into the builder passes through here: the app, the REST API, MCP, the agent and the revision routes.
export function assertDashboardBuilderOn(context: Pick<Context, "org">) {
  if (
    !getBackendFeatureValue(
      "new-dashboard-builder",
      false,
      getTrustedOrgAttributes(context.org),
    )
  ) {
    throw new BadRequestError(
      "The dashboard builder is not enabled for this organization.",
    );
  }
}

// A dashboard's own rule: its edit level, then the dashboards permission.
function canEdit(context: Context, snapshot: DashboardInterface): boolean {
  try {
    return context.models.dashboards.canEdit(snapshot);
  } catch {
    // The model throws when the plan has no dashboards.
    return false;
  }
}

// Drafts of a dashboard need no approval; anyone who can edit it can publish one.
export const dashboardAdapter: EntityRevisionAdapter<DashboardInterface> = {
  getModel(context: Context) {
    return context.models.dashboards;
  },

  buildSnapshot(entity: DashboardInterface): DashboardInterface {
    const source = entity as Record<string, unknown>;
    return Object.fromEntries(
      SNAPSHOT_KEYS.flatMap((key) =>
        (source[key] ?? null) === null ? [] : [[key, source[key]]],
      ),
    ) as DashboardInterface;
  },

  // A refresh of the live dashboard rewrites result ids; that is not a draft falling behind.
  behindLiveView: withoutDashboardResults,

  isRevisionRequired: () => false,
  coalesceEdits: true,
  getUpdatableFields: () => UPDATABLE_FIELDS,

  // The same rule the dashboards model reads by.
  canRead(context: Context, snapshot: DashboardInterface): boolean {
    return (
      context.permissions.canReadMultiProjectResource(snapshot.projects) &&
      !(
        (snapshot.shareLevel === "private" || snapshot.isDraft) &&
        snapshot.userId !== context.userId
      )
    );
  },
  // Until it is published, a revision is for the people who can edit the dashboard.
  canReadUnpublished: canEdit,
  canCreate: canEdit,
  canUpdate: canEdit,
  // Deleting a revision outright, not discarding a draft, which anyone who can edit may do.
  canDelete(context: Context, snapshot: DashboardInterface): boolean {
    return (
      snapshot.userId === context.userId ||
      context.permissions.canSuperDeleteReport()
    );
  },

  // A new draft needs the builder on, whichever route makes it; one that exists stays editable.
  async validateRevisionWrite(context, { live, revision, direct }) {
    if (revision) return;
    if (live.experimentId) {
      throw new BadRequestError("Experiment dashboards do not support drafts.");
    }
    assertDashboardBuilderOn(context);
    // The page and the draft routes work on an editor's one draft; a second would never be the one shown.
    // ponytail: two requests at once can still both pass; the draft routes drop the later one, the shared route does not.
    if (
      !direct &&
      (await context.models.revisions.getOpenByTargetAndAuthor(
        "dashboard",
        live.id,
        context.actorId,
      ))
    ) {
      throw new BadRequestError(
        "You already have a draft of this dashboard. Publish or discard it before starting another.",
      );
    }
  },

  isApprovalRequired: () => false,
  canBypassApproval: canEdit,
  // The schedule job runs without a user, and an unpublished revision is only for people who can edit.
  canSchedulePublish: () => false,

  // Publishing a never-published dashboard with nothing changed still makes it one others can see.
  async beforeNoOpMerge(context: Context, entity: DashboardInterface) {
    if (entity.isDraft) {
      await context.models.dashboards.update(entity, { isDraft: false });
    }
  },

  async applyChanges(
    context: Context,
    entity: DashboardInterface,
    changes: Record<string, unknown>,
    options?: {
      guarded?: boolean;
      isCompensation?: boolean;
      onPersisted?: (result: ApplyChangesResult) => void;
    },
  ): Promise<ApplyChangesResult> {
    const filtered = filterUpdatableChanges(
      changes,
      entity as Record<string, unknown>,
      UPDATABLE_FIELDS,
    );
    // An annotation goes with its block; undoing a failed publish puts back exactly what was there.
    if (!options?.isCompensation) {
      const blocks = (filtered.blocks ?? entity.blocks) as { id: string }[];
      const annotations = (
        "annotations" in filtered ? filtered.annotations : entity.annotations
      ) as DashboardInterface["annotations"] | null;
      const kept = (annotations ?? []).filter(
        (a) => !a.blockId || blocks.some((b) => b.id === a.blockId),
      );
      if (isEqual(kept, entity.annotations ?? [])) delete filtered.annotations;
      else filtered.annotations = kept.length ? kept : null;
    }
    const updates: Record<string, unknown> = {
      // A patch clears a field with null; the dashboard stores it as absent.
      ...Object.fromEntries(
        Object.entries(filtered).map(([key, value]) => [
          key,
          value ?? undefined,
        ]),
      ),
      // The first publish is what makes a dashboard visible to others.
      ...(entity.isDraft ? { isDraft: false } : {}),
      // A first publish that failed after this write is taken back with it.
      ...(options?.isCompensation && changes.isDraft === true
        ? { isDraft: true }
        : {}),
    };
    const persistedKeys = Object.keys(updates);
    if (!persistedKeys.length) {
      const nothing = { persistedKeys, written: null };
      options?.onPersisted?.(nothing);
      return nothing;
    }
    const dashboards = context.models.dashboards;
    const write = options?.guarded
      ? dashboards.updateIfUnchanged.bind(dashboards)
      : dashboards.update.bind(dashboards);
    const written = (await write(entity, updates, undefined, {
      onWritten: (doc) =>
        options?.onPersisted?.({
          persistedKeys,
          written: doc as Record<string, unknown>,
        }),
    })) as Record<string, unknown>;
    return { persistedKeys, written };
  },
};
