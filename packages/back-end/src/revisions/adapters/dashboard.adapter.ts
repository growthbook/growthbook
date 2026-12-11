import {
  withoutDashboardResults,
  DASHBOARD_REVISION_FIELDS,
  DashboardInterface,
  dashboardInterface,
} from "shared/enterprise";
import type { Context } from "back-end/src/models/BaseModel";
import {
  ApplyChangesResult,
  EntityRevisionAdapter,
  filterUpdatableChanges,
} from "back-end/src/revisions/EntityRevisionAdapter";

const SNAPSHOT_KEYS = Object.keys(dashboardInterface.shape);
const UPDATABLE_FIELDS: ReadonlySet<string> = new Set(
  DASHBOARD_REVISION_FIELDS,
);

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
  canCreate: canEdit,
  canUpdate: canEdit,
  // Discarding someone else's draft is for the dashboard's owner or an admin.
  canDelete(context: Context, snapshot: DashboardInterface): boolean {
    return (
      snapshot.userId === context.userId ||
      context.permissions.canSuperDeleteReport()
    );
  },

  isApprovalRequired: () => false,
  canBypassApproval: canEdit,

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
      onPersisted?: (result: ApplyChangesResult) => void;
    },
  ): Promise<ApplyChangesResult> {
    const filtered = filterUpdatableChanges(
      changes,
      entity as Record<string, unknown>,
      UPDATABLE_FIELDS,
    );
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
