import { RevisionTargetType, revisionTargetType } from "shared/enterprise";
import type { ApiReqContext } from "back-end/types/api";
import type { ReqContext } from "back-end/types/request";
import type { Context } from "back-end/src/models/BaseModel";
import type { EntityRevisionAdapter } from "back-end/src/revisions/EntityRevisionAdapter";
import { savedGroupAdapter } from "back-end/src/revisions/adapters/saved-group.adapter";
import { constantAdapter } from "back-end/src/revisions/adapters/constant.adapter";
import { configAdapter } from "back-end/src/revisions/adapters/config.adapter";
import { sdkConnectionAdapter } from "back-end/src/revisions/adapters/sdk-connection.adapter";
import { dashboardAdapter } from "back-end/src/revisions/adapters/dashboard.adapter";

// Registry mapping entity types to their adapter implementations.
// To add a new entity type:
//   1. Create packages/back-end/src/revisions/adapters/<entity>.adapter.ts
//   2. Add it to this registry
const registry: Record<RevisionTargetType, EntityRevisionAdapter> = {
  "saved-group": savedGroupAdapter as EntityRevisionAdapter,
  constant: constantAdapter as EntityRevisionAdapter,
  config: configAdapter as EntityRevisionAdapter,
  "sdk-connection": sdkConnectionAdapter as EntityRevisionAdapter,
  dashboard: dashboardAdapter as EntityRevisionAdapter,
};

/**
 * Return the adapter for the given entity type.
 * Provides all entity-specific logic (permissions, snapshot building, applying changes, etc.)
 * without hardcoding entity types in the core revision infrastructure.
 */
export function getAdapter(type: RevisionTargetType): EntityRevisionAdapter {
  return registry[type];
}

/**
 * Return the entity types whose approval flow is enabled in this org.
 * Used by inbox/badge queries so we don't surface revisions for types that
 * the org has disabled the approval flow for.
 */
export function getApprovalEnabledEntityTypes(
  context: ReqContext | ApiReqContext,
): RevisionTargetType[] {
  return revisionTargetType.filter((type) =>
    getAdapter(type).isApprovalRequired(context as Context),
  );
}

/**
 * Convenience wrapper that returns the live-entity model for the given type.
 * Delegates to the adapter's getModel() method.
 */
export const getEntityModel = (
  context: ReqContext | ApiReqContext,
  entityType: RevisionTargetType,
) => {
  return getAdapter(entityType).getModel(context as Context);
};
