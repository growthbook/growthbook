import {
  ApiCustomHook,
  CustomHookInterface,
  CustomHookType,
  customHookValidator,
  featureHookContextArgsUsed,
  hookEntityType,
} from "shared/validators";
import { getConfigAncestorKeys } from "shared/util";
import { UpdateProps } from "shared/types/base-model";
import { ExperimentInterface } from "shared/types/experiment";
import { SDKConnectionInterface } from "shared/types/sdk-connection";
import { FeatureInterface } from "shared/types/feature";
import { MakeModelClass } from "./BaseModel";

// Whether a hook applies to the entity being validated. Entity-scoped hooks
// (feature/config) match by their exact `entityId`; a config-scoped hook also
// matches every descendant of `entityId` (any target whose `ancestorIds`
// include it). Global/project hooks (no entityType) match by project (empty
// projects = all). Callers pre-filter by `hook` type, so an entity-scoped match
// can only ever be the correct entity type. Pure + exported for unit testing.
export function customHookMatchesScope(
  hook: Pick<CustomHookInterface, "entityType" | "entityId" | "projects">,
  target: {
    entityId?: string;
    // A list for an entity in several projects; any one of them matches.
    project?: string | string[];
    ancestorIds?: string[];
  },
): boolean {
  if (hook.entityType && hook.entityId) {
    if (hook.entityId === target.entityId) return true;
    return (target.ancestorIds ?? []).includes(hook.entityId);
  }
  return (
    !hook.projects.length ||
    [target.project ?? ""].flat().some((p) => hook.projects.includes(p))
  );
}

const BaseClass = MakeModelClass({
  schema: customHookValidator,
  collectionName: "customhooks",
  idPrefix: "hook_",
  auditLog: {
    entity: "customHook",
    createEvent: "customHook.create",
    updateEvent: "customHook.update",
    deleteEvent: "customHook.delete",
  },
  globallyUniquePrimaryKeys: false,
  // Execution bookkeeping shouldn't bump dateUpdated or emit an audit event
  // per hook run.
  skipDateUpdatedFields: ["lastSuccess", "lastFailure"],
  skipAuditLogFields: ["lastSuccess", "lastFailure"],
});

export class CustomHookModel extends BaseClass {
  // Whether the caller can read each scoped entity, by `${entityType}:${entityId}`,
  // looked up without the caller's filter so an unreadable entity's hook is hidden
  private entityReadable = new Map<string, boolean>();

  protected async populateForeignRefs(docs: CustomHookInterface[]) {
    await super.populateForeignRefs(docs);
    const ids = (type: string) => [
      ...new Set(
        docs.flatMap((d) =>
          d.entityType === type && d.entityId ? [d.entityId] : [],
        ),
      ),
    ];
    const { permissions } = this.context;
    const set = (type: string, id: string, readable: boolean) =>
      this.entityReadable.set(`${type}:${id}`, readable);

    // Models loaded here: their imports cycle back to this one. The empty
    // arms are cast because tsc can lose these imports' types in that cycle.
    const [features, experiments, configs, connections] = await Promise.all([
      ids("feature").length
        ? import("back-end/src/models/FeatureModel").then((m) =>
            m.getFeatureProjectsByIds(this.context, ids("feature")),
          )
        : new Map<string, string | undefined>(),
      ids("experiment").length
        ? import("back-end/src/models/ExperimentModel").then((m) =>
            m.dangerouslyGetExperimentsByIdsBypassPermission(
              this.context.org.id,
              ids("experiment"),
            ),
          )
        : ([] as ExperimentInterface[]),
      ids("config").length
        ? this.context.models.configs.getProjectsByKeys(ids("config"))
        : new Map<string, string | undefined>(),
      ids("sdkConnection").length
        ? import("back-end/src/models/SdkConnectionModel").then((m) =>
            m.findSDKConnectionsByIds(this.context, ids("sdkConnection")),
          )
        : ([] as SDKConnectionInterface[]),
    ]);
    const single = (project?: string) =>
      permissions.canReadSingleProjectResource(project);
    features.forEach((project, id) => set("feature", id, single(project)));
    experiments.forEach((e) => set("experiment", e.id, single(e.project)));
    configs.forEach((project, key) => set("config", key, single(project)));
    connections.forEach((c) =>
      set(
        "sdkConnection",
        c.id,
        permissions.canReadMultiProjectResource(c.projects),
      ),
    );
  }

  private featureRef(doc: CustomHookInterface): FeatureInterface | null {
    if (doc.entityType !== "feature" || !doc.entityId) return null;
    return this.getForeignRefs(doc, false).feature ?? null;
  }

  private experimentRef(doc: CustomHookInterface): ExperimentInterface | null {
    if (doc.entityType !== "experiment" || !doc.entityId) return null;
    return this.getForeignRefs(doc, false).experiment ?? null;
  }

  // Config- and SDK Connection-scoped hooks fall through to the generic
  // `canCreate/Update/Delete CustomHook` gates below (org-level
  // `manageCustomHooks`) rather than a per-entity permission: neither is a
  // `getForeignRefs` type, so a per-entity check can't run in these
  // synchronous permission methods. Managing
  // sandboxed hooks is an org-level operation, so this is a deliberate (safe)
  // simplification vs the feature-scoped `canManageFeatureCustomHooks` path.

  protected canCreate(doc: CustomHookInterface): boolean {
    const feature = this.featureRef(doc);
    if (feature) {
      return this.context.permissions.canManageFeatureCustomHooks(feature);
    }
    const experiment = this.experimentRef(doc);
    if (experiment) {
      return this.context.permissions.canManageExperimentCustomHooks(
        experiment,
      );
    }
    return this.context.permissions.canCreateCustomHook(doc);
  }
  // An entity-scoped hook reads like its entity; one whose entity is gone keeps
  // its own projects, so it stays manageable
  protected canRead(doc: CustomHookInterface): boolean {
    return (
      this.entityReadable.get(`${doc.entityType}:${doc.entityId}`) ??
      this.context.permissions.canReadMultiProjectResource(doc.projects)
    );
  }
  protected canUpdate(
    existing: CustomHookInterface,
    _updates: UpdateProps<CustomHookInterface>,
    newDoc: CustomHookInterface,
  ): boolean {
    // The scope is editable, so a retarget must be permitted against BOTH the
    // old and new target (it removes validation from one resource and adds it
    // to another). When the scope doesn't change this is a single check.
    const canManage = (doc: CustomHookInterface): boolean => {
      const feature = this.featureRef(doc);
      if (feature) {
        return this.context.permissions.canManageFeatureCustomHooks(feature);
      }
      const experiment = this.experimentRef(doc);
      if (experiment) {
        return this.context.permissions.canManageExperimentCustomHooks(
          experiment,
        );
      }
      return this.context.permissions.canUpdateCustomHook(existing, newDoc);
    };
    return canManage(existing) && canManage(newDoc);
  }
  protected canDelete(doc: CustomHookInterface): boolean {
    const feature = this.featureRef(doc);
    if (feature) {
      return this.context.permissions.canManageFeatureCustomHooks(feature);
    }
    const experiment = this.experimentRef(doc);
    if (experiment) {
      return this.context.permissions.canManageExperimentCustomHooks(
        experiment,
      );
    }
    return this.context.permissions.canDeleteCustomHook(doc);
  }

  private assertCanWriteFlagContextRead(
    doc: CustomHookInterface,
    previousDoc?: CustomHookInterface,
  ) {
    if (hookEntityType[doc.hook] !== "feature") return;
    const unchanged =
      previousDoc &&
      previousDoc.code === doc.code &&
      previousDoc.hook === doc.hook &&
      previousDoc.entityType === doc.entityType &&
      previousDoc.entityId === doc.entityId;
    if (unchanged) return;

    const names = featureHookContextArgsUsed(doc.code);
    if (!names.length) return;

    const { permissions } = this.context;
    if (permissions.canWriteHookReadingFlagContext()) return;
    permissions.throwPermissionError(
      `This hook uses ${names.join(", ")}, which can include details from Projects you cannot see. Writing it requires the Custom Hooks Full Access permission for all Projects.`,
    );
  }

  // Ensure scoped hooks are well-formed and point at a real resource.
  protected async customValidation(
    doc: CustomHookInterface,
    previousDoc?: CustomHookInterface,
  ) {
    const entityType = doc.entityType ?? null;
    // An empty entityId would pass the pairing check below but fail entity
    // matching, silently degrading the hook to project scope with projects: []
    // — i.e. matching everything. Treat it as absent so the pairing check fires.
    const entityId =
      (doc.entityId ?? null) === "" ? null : (doc.entityId ?? null);

    if ((entityType === null) !== (entityId === null)) {
      throw new Error(
        "Custom hooks must specify both entityType and entityId, or neither",
      );
    }

    if (entityType !== null && entityType !== hookEntityType[doc.hook]) {
      throw new Error(
        `A ${doc.hook} hook cannot be scoped to a ${doc.entityType}`,
      );
    }

    // Entity-scoped hooks derive their scope from the entity alone; stray
    // projects would silently narrow the permission checks.
    if (entityType !== null && doc.projects.length) {
      throw new Error("Entity-scoped custom hooks cannot set projects");
    }

    this.assertCanWriteFlagContextRead(doc, previousDoc);

    // Only verify entity existence when the scope is being set or retargeted —
    // otherwise a hook pinned to a since-deleted entity could never be
    // disabled, renamed, or cleaned up.
    const scopeChanged =
      !previousDoc ||
      (previousDoc.entityType ?? null) !== entityType ||
      (previousDoc.entityId ?? null) !== entityId;
    if (!scopeChanged) return;

    if (entityType === "feature" && this.featureRef(doc) === null) {
      throw new Error(`Could not find feature for custom hook: ${entityId}`);
    }

    // Configs are scoped by their org-unique `key`.
    if (entityType === "config" && entityId) {
      const config = await this.context.models.configs.getByKey(entityId);
      if (!config) {
        throw new Error(`Could not find Config for custom hook: ${entityId}`);
      }
    }

    if (entityType === "experiment" && this.experimentRef(doc) === null) {
      throw new Error(`Could not find experiment for custom hook: ${entityId}`);
    }

    if (entityType === "sdkConnection" && entityId) {
      // Loaded here: the connection model's imports cycle back to this one.
      const { findSDKConnectionById } = await import(
        "back-end/src/models/SdkConnectionModel"
      );
      if (!(await findSDKConnectionById(this.context, entityId))) {
        throw new Error(
          `Could not find SDK Connection for custom hook: ${entityId}`,
        );
      }
    }
  }

  public toApiInterface(hook: CustomHookInterface): ApiCustomHook {
    return {
      id: hook.id,
      name: hook.name,
      hook: hook.hook,
      code: hook.code,
      enabled: hook.enabled,
      projects: hook.projects,
      // `?? undefined`: raw Mongo docs can carry nulls the interface types as
      // absent — normalize so responses omit the keys instead of emitting null.
      entityType: hook.entityType ?? undefined,
      entityId: hook.entityId ?? undefined,
      incrementalChangesOnly: hook.incrementalChangesOnly ?? undefined,
      lastSuccess: hook.lastSuccess?.toISOString(),
      lastFailure: hook.lastFailure?.toISOString(),
      dateCreated: hook.dateCreated.toISOString(),
      dateUpdated: hook.dateUpdated.toISOString(),
    };
  }

  public async getByHook(
    hook: CustomHookType,
    project: string | string[] = "",
    entityId: string = "",
    // The target config's staged immediate bases, when the hook type targets
    // configs. A config-scoped hook matches the lineage the write is about to
    // create, so a re-parenting publish is judged by the family it's entering.
    // Falls back to the stored config's bases.
    configBases?: { parent?: string; extends?: string[] },
  ) {
    // Which hooks run must never depend on who is asking, so no read filter
    const hooks = await this._find(
      { hook, enabled: true },
      { bypassReadPermissionChecks: true },
    );

    // The ancestor walk reads the whole config collection — only pay for it
    // when a config-scoped hook could match this target as a descendant.
    let ancestorIds: string[] | undefined;
    const needsAncestors = hooks.some(
      (h) => h.entityType === "config" && h.entityId && h.entityId !== entityId,
    );
    if (needsAncestors) {
      const all = await this.context.models.configs.getAllForReconcile();
      const byKey = new Map(all.map((c) => [c.key, c]));
      ancestorIds = [
        ...getConfigAncestorKeys(
          configBases ?? byKey.get(entityId) ?? {},
          byKey,
        ),
      ];
    }

    return hooks.filter((h) =>
      customHookMatchesScope(h, { entityId, project, ancestorIds }),
    );
  }

  // Same as update(), but records a distinct `customHook.revert` audit event so
  // reverts stand out from ordinary edits in the history.
  public revertUpdate(
    existing: CustomHookInterface,
    updates: UpdateProps<CustomHookInterface>,
  ) {
    return this._updateOne(existing, updates, {
      auditEvent: "customHook.revert",
    });
  }

  public logSuccess(hook: CustomHookInterface) {
    this.dangerousUpdateBypassPermission(hook, {
      lastSuccess: new Date(),
    }).catch(() => {});
  }

  public logFailure(hook: CustomHookInterface) {
    this.dangerousUpdateBypassPermission(hook, {
      lastFailure: new Date(),
    }).catch(() => {});
  }
}
