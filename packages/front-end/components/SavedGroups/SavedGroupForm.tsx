import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import {
  MAX_SAVED_GROUP_DESCRIPTION_LENGTH,
  isInternalAttributeName,
} from "shared/constants";
import { FC, useEffect, useMemo, useRef, useState } from "react";
import {
  CreateSavedGroupProps,
  UpdateSavedGroupProps,
  SavedGroupEnvironmentOverrides,
  SavedGroupInterface,
  SavedGroupType,
  SavedGroupWithoutValues,
} from "shared/types/saved-group";
import {
  Revision,
  applyTopLevelPatchOps,
  JsonPatchOperation,
  getApprovalFlowSettings,
} from "shared/enterprise";
import { savedGroupEnvironmentOverridesValidator } from "shared/validators";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useRouter } from "next/router";
import {
  draftValuesEqual,
  withEnvironmentOverride,
  withUploadVersion,
  isIdListSupportedAttribute,
  isRemoteGroupSupportedAttribute,
  validateAndFixCondition,
} from "shared/util";
import { getDefaultProjectsForNewResource } from "shared/demo-datasource";
import { PiPlus } from "react-icons/pi";
import clsx from "clsx";
import { Box, Flex, Text } from "@radix-ui/themes";
import { useIncrementer } from "@/hooks/useIncrementer";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useAttributeSchema, useEnvironments } from "@/services/features";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useUser } from "@/services/UserContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import ConditionInput from "@/components/Features/ConditionInput";
import { IdListItemInput } from "@/components/SavedGroups/IdListItemInput";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import Tooltip from "@/components/Tooltip/Tooltip";
import MultiSelectField from "@/ui/MultiSelectField";
import useOrgSettings from "@/hooks/useOrgSettings";
import Link from "@/ui/Link";
import SelectOwner from "@/components/Owner/SelectOwner";
import Callout from "@/ui/Callout";
import LargeSavedGroupPerformanceWarning, {
  useLargeSavedGroupSupport,
} from "@/components/SavedGroups/LargeSavedGroupSupportWarning";
import {
  EnvironmentUploadChoice,
  EnvironmentUploadFields,
  environmentUploadChoice,
  environmentUploadOverride,
  UploadTarget,
  UseUploadTargetFields,
} from "@/components/SavedGroups/RemoteGroupUploadTargets";
import ConflictCallout, {
  ConflictProvider,
} from "@/components/DraftConflicts/ConflictContext";
import { useDraftConflict } from "@/components/DraftConflicts/useDraftConflict";
import { namedProjectsFormatter } from "@/components/DraftConflicts/conflictValues";
import SavedGroupDraftSelectorForChanges, {
  DraftMode,
} from "@/components/SavedGroups/SavedGroupDraftSelectorForChanges";

import useProjectOptions from "@/hooks/useProjectOptions";
import { draftModeCta } from "@/components/DraftSelector";

/** The uploads in a 409 response's `conflict.current`. */
const conflictUploadsValidator = z.object({
  current: z
    .object({
      currentUploadVersion: z.number().nullable().optional(),
      environmentOverrides: savedGroupEnvironmentOverridesValidator.optional(),
    })
    .nullable()
    .optional(),
});

// The uploads are form values so resolving a conflict can change them.
type SavedGroupFormValues = CreateSavedGroupProps &
  Pick<UpdateSavedGroupProps, "currentUploadVersion" | "environmentOverrides">;

export const SAVED_GROUP_TYPE_LABELS: Record<SavedGroupType, string> = {
  condition: "Condition Group",
  list: "ID List",
  remote: "Remote Group",
};

const SavedGroupForm: FC<{
  close: () => void;
  current: Partial<SavedGroupInterface>;
  type: SavedGroupType;
  approvalFlowRequired?: boolean;
  metadataReviewRequired?: boolean;
  onRevisionCreated?: (revision: Revision) => void;
  openRevisions?: Revision[];
  allRevisions?: Revision[];
  selectedRevision?: Revision | null;
  onSelectRevision?: (revision: Revision | null) => void;
  liveVersion?: SavedGroupInterface;
  editInfoOnly?: boolean;
  editConditionOnly?: boolean;
  focusDescription?: boolean;
  /** Remote groups: use this upload version, by default or in some environments. */
  useUploadVersion?: number;
  /** Remote groups: change which upload this environment uses, and nothing else. */
  editEnvironment?: string;
  autoBypassApproval?: boolean;
  mutate?: () => void | Promise<void>;
}> = ({
  close,
  current,
  type,
  approvalFlowRequired,
  metadataReviewRequired,
  onRevisionCreated,
  openRevisions = [],
  allRevisions,
  selectedRevision,
  onSelectRevision,
  liveVersion,
  editInfoOnly = false,
  editConditionOnly = false,
  focusDescription = false,
  useUploadVersion,
  editEnvironment,
  autoBypassApproval = false,
  mutate,
}) => {
  const { apiCall, orgId } = useAuth();
  const router = useRouter();
  const settings = useOrgSettings();
  const { savedGroupSizeLimit } = settings;
  const { user } = useUser();
  const permissionsUtil = usePermissionsUtil();

  // Resolved against the group's own projects, so a project override applies.
  const approvalFlow = getApprovalFlowSettings(
    settings.approvalFlows,
    "saved-group",
    current.projects ?? [],
  );
  const isApprovalFlowRequired =
    approvalFlowRequired ?? !!approvalFlow?.required;
  const isMetadataReviewRequired =
    metadataReviewRequired ??
    (isApprovalFlowRequired && (approvalFlow?.requireMetadataReview ?? true));

  const canAdminPublish =
    !!isApprovalFlowRequired &&
    !!current.id &&
    (user?.role === "admin" ||
      (current.projects?.length
        ? current.projects.every((project) =>
            permissionsUtil.canBypassSavedGroupApprovalChecks({
              project: project || "",
            }),
          )
        : permissionsUtil.canBypassSavedGroupApprovalChecks({ project: "" })));

  // Metadata-only edit when the org's saved-group approval flow is on but
  // metadata review is off: skip the publish-now affordance in this form
  // (the user can publish from the page-level "Review & Publish" button)
  // and use revision terminology in the radio. We don't apply this when
  // approval is off entirely — without any review gate, the form keeps its
  // existing publish-now option as the convenience path.
  const isMetadataOnlyRevisionFlow =
    !!editInfoOnly && isApprovalFlowRequired && !isMetadataReviewRequired;

  const isDraftRevision = (r: Revision) =>
    ["draft", "pending-review", "changes-requested", "approved"].includes(
      r.status,
    );

  // Pick the initial draft to target: prefer the revision the caller already
  // has selected, then the current user's own open draft. Anything else falls
  // back to "Create a new draft" — we intentionally never auto-select
  // "Publish now" and we don't silently target someone else's work-in-progress.
  const [draftSelectedId, setDraftSelectedId] = useState<string | null>(() => {
    if (selectedRevision && isDraftRevision(selectedRevision))
      return selectedRevision.id;
    const myDraft = openRevisions.find(
      (r) => isDraftRevision(r) && r.authorId === user?.id,
    );
    return myDraft?.id ?? null;
  });

  // Default mode: in the metadata-only revision flow we always start on
  // "Add to a new revision" so users get a fresh revision per metadata edit
  // (instead of silently appending onto whatever happens to be open). Other
  // modes default to the existing-draft picker when the user already has an
  // open draft to target.
  const [draftMode, setDraftMode] = useState<DraftMode>(() => {
    if (isMetadataOnlyRevisionFlow) return "new";
    return draftSelectedId ? "existing" : "new";
  });
  const cta = draftModeCta(draftMode, {
    bypassesApproval: isApprovalFlowRequired && !autoBypassApproval,
    publishLabel: editInfoOnly ? "Save" : "Publish",
  });

  const allRevisionsForLabel = allRevisions ?? openRevisions;

  const [conditionKey, forceConditionRender] = useIncrementer();

  const [internalSelectedRevision] = useState<Revision | null>(
    selectedRevision ?? null,
  );

  const attributeSchema = useAttributeSchema();
  const environments = useEnvironments();

  // Use controlled or internal state for selected revision
  const currentRevision =
    onSelectRevision !== undefined
      ? (selectedRevision ?? null)
      : internalSelectedRevision;

  // Editing is only blocked when viewing a discarded/merged revision in
  // read-only (and only when metadata review is enforced). The previous
  // "live has open drafts" block is no longer needed — the draft selector
  // inside this modal lets the user explicitly choose to target an existing
  // draft, create a new one, or publish, so there's nothing to protect
  // against.
  const isEditBlocked =
    isMetadataReviewRequired &&
    (currentRevision?.status === "discarded" ||
      currentRevision?.status === "merged");

  const { mutateDefinitions, project, getProjectById } = useDefinitions();
  const largeSavedGroupSupport = useLargeSavedGroupSupport(project);

  const { data: savedGroupsData } = useApi<{
    savedGroups: SavedGroupWithoutValues[];
  }>("/saved-groups");
  const savedGroups = useMemo(
    () => (savedGroupsData?.savedGroups ?? []).filter((sg) => !sg.archived),
    [savedGroupsData],
  );
  const savedGroupsLoaded = savedGroupsData !== undefined;

  const [showDescription, setShowDescription] = useState(focusDescription);
  const [upgradeModal, setUpgradeModal] = useState(false);
  const [adminBypassSizeLimit, setAdminBypassSizeLimit] = useState(false);

  useEffect(() => {
    if (current.description) {
      setShowDescription(true);
    }
  }, [current]);

  const form = useForm<SavedGroupFormValues>({
    defaultValues: {
      currentUploadVersion: useUploadVersion ?? current.currentUploadVersion,
      environmentOverrides: current.environmentOverrides ?? {},
      groupName: current.groupName || "",
      owner: current.owner || "",
      attributeKey: current.attributeKey || "",
      condition: current.condition || "",
      type,
      values: current.values || [],
      description: current.description || "",
      projects:
        current.projects ||
        getDefaultProjectsForNewResource({
          project,
          organizationId: orgId || undefined,
        }),
    },
  });

  // Flag-only: a condition blob and an id list can't be merged granularly, so
  // the guard surfaces the change and makes the user choose rather than
  // silently overwriting it.
  const conflictInitial: Record<string, unknown> = {
    groupName: current.groupName ?? "",
    owner: current.owner ?? "",
    description: current.description ?? "",
    projects: current.projects ?? [],
    ...(current.type === "condition"
      ? { condition: current.condition ?? "" }
      : current.type === "remote"
        ? {
            currentUploadVersion: current.currentUploadVersion ?? null,
            environmentOverrides: current.environmentOverrides ?? {},
          }
        : { values: current.values ?? [] }),
  };
  const conflict = useDraftConflict<Record<string, unknown>>({
    initial: conflictInitial,
    labels: {
      groupName: "Name",
      owner: "Owner",
      description: "Description",
      projects: "Projects",
      condition: "Condition",
      values: "IDs",
      currentUploadVersion: "Upload version",
      environmentOverrides: "Environment uploads",
    },
    formatters: {
      projects: namedProjectsFormatter(getProjectById),
    },
    form,
    isNewDraft: draftMode === "new",
    entityNoun: "saved group",
  });

  const descriptionContested = conflict.providerProps.contested.some(
    (c) => c.key === "description",
  );

  // Live state pinned at open. Publish/new-draft submits compare against live,
  // which the hook baseline only describes when the conflict came from live.
  const [livePin] = useState<SavedGroupInterface | undefined>(
    () => liveVersion,
  );

  // The uploads the change starts from, set when the form is seeded
  const uploadBase = useRef<{
    currentUploadVersion: number | undefined;
    environmentOverrides: SavedGroupEnvironmentOverrides;
  }>({
    currentUploadVersion: current.currentUploadVersion,
    environmentOverrides: current.environmentOverrides ?? {},
  });
  const [targetsEnvironments, setTargetsEnvironments] = useState(false);
  const formOverrides = form.watch("environmentOverrides");
  // The checked environments are read from the form, so taking their version
  // in a conflict unchecks the environments it changed.
  const uploadTarget: UploadTarget = {
    environments: targetsEnvironments
      ? environments
          .map((e) => e.id)
          .filter(
            (id) => formOverrides?.[id]?.uploadVersion === useUploadVersion,
          )
      : null,
  };
  const [chosenEnvironmentUpload, setChosenEnvironmentUpload] =
    useState<EnvironmentUploadChoice>(() =>
      environmentUploadChoice(
        editEnvironment
          ? current.environmentOverrides?.[editEnvironment]
          : undefined,
      ),
    );
  // Read from the form, so a conflict resolution shows in the dialog. Only an
  // override with no version picked yet isn't in the form.
  const editedOverride = editEnvironment
    ? form.watch("environmentOverrides")?.[editEnvironment]
    : undefined;
  const environmentChoice: EnvironmentUploadChoice =
    chosenEnvironmentUpload.type === "own" &&
    chosenEnvironmentUpload.version === null &&
    editedOverride === undefined
      ? chosenEnvironmentUpload
      : environmentUploadChoice(editedOverride);
  const applyUploadTarget = (target: UploadTarget) => {
    setTargetsEnvironments(target.environments !== null);
    if (useUploadVersion === undefined) return;
    const next = withUploadVersion(
      uploadBase.current,
      useUploadVersion,
      target.environments,
    );
    form.setValue("currentUploadVersion", next.currentUploadVersion);
    form.setValue("environmentOverrides", next.environmentOverrides);
  };
  const applyEnvironmentChoice = (choice: EnvironmentUploadChoice) => {
    setChosenEnvironmentUpload(choice);
    if (!editEnvironment) return;
    form.setValue(
      "environmentOverrides",
      withEnvironmentOverride(
        uploadBase.current.environmentOverrides,
        editEnvironment,
        environmentUploadOverride(choice),
      ),
    );
  };
  /**
   * The overrides an upload change saves: `uploadBase`'s, with only the
   * environments this dialog edits taken from the form. Keeping your version
   * after a conflict then doesn't drop someone else's change to another
   * environment.
   */
  const editedOverrides = (
    formOverrides: SavedGroupEnvironmentOverrides | undefined,
  ) =>
    (editEnvironment
      ? [editEnvironment]
      : (uploadTarget.environments ?? [])
    ).reduce(
      (overrides, environment) =>
        withEnvironmentOverride(
          overrides,
          environment,
          formOverrides?.[environment] ?? null,
        ),
      uploadBase.current.environmentOverrides,
    );
  // Only "Use … as the default" changes the default. Other upload changes
  // never send it, so a stale form value can't undo someone else's change
  // after a conflict.
  const setsDefaultUpload =
    useUploadVersion !== undefined && uploadTarget.environments === null;
  /** Rebuilds the upload fields from `uploadBase` plus the user's choice. */
  const reapplyUploadChoice = () => {
    if (useUploadVersion !== undefined) {
      applyUploadTarget(uploadTarget);
    } else if (editEnvironment) {
      form.setValue(
        "currentUploadVersion",
        uploadBase.current.currentUploadVersion,
      );
      applyEnvironmentChoice(environmentChoice);
    }
  };

  // Rebase an upload change on the target picked in the draft selector, so
  // the dialog shows that target's uploads, keeps its other overrides and
  // sends them as the conflict baseline. The user's choice is kept.
  const targetKey = `${draftMode}:${draftMode === "existing" ? draftSelectedId : ""}`;
  const targetKeyRef = useRef(targetKey);
  useEffect(() => {
    if (targetKeyRef.current === targetKey) return;
    targetKeyRef.current = targetKey;
    if (useUploadVersion === undefined && editEnvironment === undefined) return;
    const draft =
      draftMode === "existing"
        ? openRevisions.find((r) => r.id === draftSelectedId)
        : undefined;
    const state: Partial<SavedGroupInterface> = draft
      ? applyTopLevelPatchOps(
          draft.target.snapshot as SavedGroupInterface,
          draft.target.proposedChanges as JsonPatchOperation[],
        )
      : (livePin ?? current);
    uploadBase.current = {
      currentUploadVersion: state.currentUploadVersion,
      environmentOverrides: state.environmentOverrides ?? {},
    };
    reapplyUploadChoice();
    conflict.clear({
      ...conflictInitial,
      currentUploadVersion: state.currentUploadVersion ?? null,
      environmentOverrides: state.environmentOverrides ?? {},
    });
    // Runs only when the target changes; the other values are read as they
    // are at that moment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  // Reseed only when the backing revision changes: a same-revision SWR refresh
  // must not clobber unsaved edits — the stale baseline 409s instead.
  const seedKey = currentRevision ? currentRevision.id : "__live__";
  const seededKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (seededKeyRef.current === seedKey) return;
    seededKeyRef.current = seedKey;
    let baseData: Partial<SavedGroupInterface>;

    if (currentRevision) {
      // Apply JSON Patch ops to snapshot to derive the effective draft state
      baseData = applyTopLevelPatchOps(
        currentRevision.target.snapshot as SavedGroupInterface,
        currentRevision.target.proposedChanges as JsonPatchOperation[],
      );
    } else if (liveVersion) {
      // If "Live" is selected, use the live version
      baseData = liveVersion;
    } else {
      // Fallback to current
      baseData = current;
    }

    uploadBase.current = {
      currentUploadVersion: baseData.currentUploadVersion,
      environmentOverrides: baseData.environmentOverrides ?? {},
    };
    const currentFormValues = form.getValues();
    const newValues = {
      currentUploadVersion: useUploadVersion ?? baseData.currentUploadVersion,
      environmentOverrides: baseData.environmentOverrides ?? {},
      groupName: baseData.groupName || "",
      owner: baseData.owner || "",
      attributeKey: baseData.attributeKey || "",
      condition: baseData.condition || "",
      type,
      values: baseData.values || [],
      description: baseData.description || "",
      projects:
        baseData.projects ||
        getDefaultProjectsForNewResource({
          project,
          organizationId: orgId || undefined,
        }),
    };

    // Only reset if values actually changed to avoid unnecessary re-renders
    if (JSON.stringify(currentFormValues) !== JSON.stringify(newValues)) {
      form.reset(newValues);
    }

    if (baseData.description) {
      setShowDescription(true);
    }
  }, [
    seedKey,
    currentRevision,
    liveVersion,
    useUploadVersion,
    type,
    project,
    orgId,
    form,
    current,
  ]);

  const selectedProjects = form.watch("projects") || [];

  // Publishing is its own authority: an author without it edits through drafts and is
  // never offered "publish now" — the server refuses that write. Only applies to
  // edits; creating a group isn't a publish.
  //
  // BOTH sides of a move, like the endpoint's `holdsMoveDestination`: publishing a
  // group whose projects changed lands it in the destination, so authority there is
  // required too. Judging `current` alone offered publish-now for a move into a
  // project the caller cannot publish in.
  const canAutoPublish =
    (!current.id ||
      (permissionsUtil.canRevisionAction("saved-group", "publish", current) &&
        permissionsUtil.canRevisionAction("saved-group", "publish", {
          ...current,
          projects: selectedProjects,
        }))) &&
    (!isApprovalFlowRequired || canAdminPublish);
  const projectsOptions = useProjectOptions(
    (p) =>
      current.id
        ? permissionsUtil.canRevisionAction(
            "saved-group",
            "draft",
            { projects: [p] },
            NO_ENVIRONMENT_BINDING,
          )
        : permissionsUtil.canCreateSavedGroup({ projects: [p] }),
    selectedProjects,
  );
  const canCreateWithoutProject = current.id
    ? permissionsUtil.canRevisionAction(
        "saved-group",
        "draft",
        { projects: [] },
        NO_ENVIRONMENT_BINDING,
      )
    : permissionsUtil.canCreateSavedGroup({ projects: [] });
  const hasProjectPermission = current.id
    ? permissionsUtil.canRevisionAction(
        "saved-group",
        "draft",
        { projects: selectedProjects },
        NO_ENVIRONMENT_BINDING,
      )
    : permissionsUtil.canCreateSavedGroup({ projects: selectedProjects });
  const listAboveSizeLimit = savedGroupSizeLimit
    ? (form.watch("values") ?? []).length > savedGroupSizeLimit
    : false;
  const editUploadOnly =
    useUploadVersion !== undefined || editEnvironment !== undefined;
  // Content-only edits don't touch the fields the project check is about.
  const editContentOnly = editConditionOnly || editUploadOnly;
  const uploadChoiceMade = editEnvironment
    ? !(environmentChoice.type === "own" && environmentChoice.version === null)
    : uploadTarget.environments === null ||
      uploadTarget.environments.length > 0;
  // The same comparison the submit makes, so an empty change can't be saved
  const uploadChanged =
    (setsDefaultUpload &&
      form.watch("currentUploadVersion") !==
        uploadBase.current.currentUploadVersion) ||
    !draftValuesEqual(
      editedOverrides(form.watch("environmentOverrides")),
      uploadBase.current.environmentOverrides,
    );
  const isValid = editUploadOnly
    ? uploadChoiceMade && uploadChanged
    : editInfoOnly
      ? !!form.watch("groupName")
      : editConditionOnly
        ? !!form.watch("condition")
        : !!form.watch("groupName") &&
          (type === "condition"
            ? !!form.watch("condition")
            : !!form.watch("attributeKey") &&
              (type === "remote" ||
                !listAboveSizeLimit ||
                adminBypassSizeLimit));

  const getCtaDisabledMessage = (): string | undefined => {
    if (isEditBlocked) {
      return "This revision is discarded and cannot be edited.";
    }
    if (!hasProjectPermission && !editContentOnly) {
      if (!selectedProjects.length && projectsOptions.length > 0) {
        return "Select a project to continue.";
      }
      return `You don't have permission to ${current.id ? "update" : "create"} Saved Groups.`;
    }
    if (isValid) return undefined;
    if (editEnvironment) {
      return uploadChoiceMade
        ? `${editEnvironment} already uses this upload.`
        : "Choose a version to continue.";
    }
    if (editUploadOnly) {
      if (uploadTarget.environments === null) {
        const formDefault = form.watch("currentUploadVersion");
        // After taking their version in a conflict, the default is theirs
        return formDefault !== useUploadVersion
          ? `Version ${formDefault} is the default now.`
          : `Version ${useUploadVersion} is already the default. To pin environments to it, choose "For specific environments".`;
      }
      return environments.every(
        ({ id }) =>
          uploadBase.current.environmentOverrides[id]?.uploadVersion ===
          useUploadVersion,
      )
        ? "Every environment already uses this version."
        : "Choose an environment that doesn't use this version yet.";
    }
    if (editConditionOnly) {
      return form.watch("condition")
        ? undefined
        : "Add a condition to continue.";
    }
    if (!form.watch("groupName")) return "Enter a name to continue.";
    if (editInfoOnly) return undefined;
    if (type !== "condition") {
      if (!form.watch("attributeKey")) {
        return "Select an attribute key to continue.";
      }
      return listAboveSizeLimit && !adminBypassSizeLimit
        ? "List size exceeds limit. Enable bypass or reduce size."
        : undefined;
    }
    return form.watch("condition") ? undefined : "Add a condition to continue.";
  };
  const ctaDisabledMessage = getCtaDisabledMessage();

  const isSupportedAttribute =
    type === "remote"
      ? isRemoteGroupSupportedAttribute
      : isIdListSupportedAttribute;

  // Create a Map from saved groups for cycle detection
  const groupMap = useMemo(
    () => new Map(savedGroups.map((group) => [group.id, group])),
    [savedGroups],
  );

  const flush = { marginBottom: 0 };
  // In a variable so the provider wrapper doesn't reindent the tree.
  const modalContent = (
    <ModalStandard
      trackingEventModalType="saved-group-form"
      close={close}
      open={true}
      size="lg"
      header={
        editEnvironment
          ? `Change Upload for ${editEnvironment}`
          : editUploadOnly
            ? `Use Version ${useUploadVersion}`
            : editInfoOnly
              ? "Edit Information"
              : editConditionOnly
                ? "Edit Condition"
                : `${current.id ? "Edit" : "Add"} ${SAVED_GROUP_TYPE_LABELS[type]}`
      }
      cta={current.id ? cta.label : "Submit"}
      ctaColor={current.id && cta.bypass ? "red" : "violet"}
      ctaEnabled={
        isValid &&
        (editContentOnly || hasProjectPermission) &&
        !isEditBlocked &&
        conflict.resolved
      }
      ctaDisabledReason={ctaDisabledMessage}
      submit={validatedSubmit(form, async (value) => {
        if (!editInfoOnly && type === "condition") {
          const conditionRes = validateAndFixCondition(
            value.condition,
            (c) => {
              form.setValue("condition", c);
              forceConditionRender();
            },
            true,
            groupMap,
            // Avoid false unknown-group errors while the group map is loading.
            !savedGroupsLoaded,
          );
          if (conditionRes.empty) {
            throw new Error("Condition cannot be empty");
          }
        }

        // Update existing saved group.
        //
        // Only include fields whose submitted value actually differs from
        // the baseline (`current` — the live group, or for an open draft
        // the patched snapshot the parent computes). The backend would drop
        // no-op writes anyway, but omitting them up front prevents a stale
        // form-default-vs-current mismatch (e.g. an array field whose
        // default initialised to `[]` before the sync `useEffect` ran)
        // silently turning untouched fields into real changes in the
        // produced revision.
        if (current.id) {
          const baseline = (k: keyof SavedGroupInterface) =>
            (current as Partial<SavedGroupInterface>)[k];
          const fieldChanged = (k: keyof SavedGroupFormValues) =>
            !draftValuesEqual(value[k], baseline(k));
          let payload: UpdateSavedGroupProps;
          if (editInfoOnly) {
            payload = {
              ...(fieldChanged("groupName")
                ? { groupName: value.groupName }
                : {}),
              ...(fieldChanged("owner") ? { owner: value.owner } : {}),
              ...(fieldChanged("description")
                ? { description: value.description }
                : {}),
              ...(fieldChanged("projects") ? { projects: value.projects } : {}),
            };
          } else if (editUploadOnly) {
            // Compared with the chosen target's uploads, which the form is
            // rebased on when the target changes
            const base = uploadBase.current;
            const environmentOverrides = editedOverrides(
              value.environmentOverrides,
            );
            payload = {
              ...(setsDefaultUpload &&
              value.currentUploadVersion !== base.currentUploadVersion
                ? { currentUploadVersion: value.currentUploadVersion }
                : {}),
              ...(!draftValuesEqual(
                environmentOverrides,
                base.environmentOverrides,
              )
                ? { environmentOverrides }
                : {}),
            };
          } else if (editConditionOnly) {
            payload = fieldChanged("condition")
              ? { condition: value.condition }
              : {};
          } else {
            payload = {
              ...(fieldChanged("condition")
                ? { condition: value.condition }
                : {}),
              ...(fieldChanged("groupName")
                ? { groupName: value.groupName }
                : {}),
              ...(fieldChanged("owner") ? { owner: value.owner } : {}),
              ...(fieldChanged("values") ? { values: value.values } : {}),
              ...(fieldChanged("description")
                ? { description: value.description }
                : {}),
              ...(fieldChanged("projects") ? { projects: value.projects } : {}),
            };
          }

          // Build URL with query params based on the user's selector choice.
          // `autoBypassApproval` (the metadata-only shortcut) routes "publish"
          // through `autoPublish` rather than `bypassApproval` so non-admins
          // can still save metadata changes — matching the server-side rule
          // that honours `autoPublish` even when approval is otherwise
          // required.
          const params = new URLSearchParams();

          if (draftMode === "publish") {
            if (isApprovalFlowRequired && !autoBypassApproval) {
              params.set("bypassApproval", "1");
            } else {
              params.set("autoPublish", "1");
            }
          } else if (draftMode === "existing" && draftSelectedId) {
            params.set("revisionId", draftSelectedId);
          } else {
            params.set("forceCreateRevision", "1");
          }
          const queryString = params.toString();
          const url = `/saved-groups/${current.id}${queryString ? `?${queryString}` : ""}`;

          const guard = conflict.guard(
            payload as unknown as Record<string, unknown>,
          );
          const submitBaseline =
            livePin &&
            draftMode !== "existing" &&
            (!conflict.hasConflict || conflict.conflictFromDraft)
              ? Object.fromEntries(
                  Object.keys(payload).map((k) => [
                    k,
                    // null, not undefined: JSON drops undefined, which would
                    // skip the conflict check for a group's first upload
                    k === "currentUploadVersion"
                      ? (livePin.currentUploadVersion ?? null)
                      : k === "environmentOverrides"
                        ? (livePin.environmentOverrides ?? {})
                        : (livePin as unknown as Record<string, unknown>)[k],
                  ]),
                )
              : guard.baseline;
          const res = await conflict.guarded(() =>
            apiCall<{
              status: number;
              requiresApproval?: boolean;
              revision?: Revision;
            }>(
              url,
              {
                method: "PUT",
                body: JSON.stringify({ ...payload, baseline: submitBaseline }),
              },
              (responseData) => {
                guard.onError(responseData);
                // Later choices build on the server's uploads, so they keep
                // the change that caused the conflict
                const latest = conflictUploadsValidator.safeParse(
                  responseData?.status === 409 ? responseData.conflict : null,
                );
                const server = latest.success ? latest.data.current : null;
                // It has the baseline's fields, which can include ones this
                // request didn't send
                if (server) {
                  uploadBase.current = {
                    currentUploadVersion:
                      "currentUploadVersion" in server
                        ? (server.currentUploadVersion ?? undefined)
                        : uploadBase.current.currentUploadVersion,
                    environmentOverrides:
                      server.environmentOverrides ??
                      uploadBase.current.environmentOverrides,
                  };
                }
              },
            ),
          );
          conflict.clear();

          // If a revision was created or updated, handle it
          if (res?.revision) {
            mutateDefinitions({});
            // Only call onRevisionCreated if the revision is still a draft
            // (when auto-published, the revision is already merged)
            if (res.revision.status !== "merged") {
              onRevisionCreated?.(res.revision);
            } else {
              // When auto-published, the merged revision is the new live
              // version. Refresh both SWR caches first so liveVersion reflects
              // the merge, then send the user to "live" (null) so the page
              // renders the live entity rather than the merged revision's
              // pre-edit snapshot.
              await mutate?.();
              onSelectRevision?.(null);
            }
            close();
            return;
          }
        }
        // Create new saved group
        let createdId: string | null = null;
        if (!current.id) {
          const payload: CreateSavedGroupProps = {
            ...value,
          };
          const res = await apiCall<{ savedGroup: SavedGroupInterface }>(
            `/saved-groups`,
            {
              method: "POST",
              body: JSON.stringify(payload),
            },
            (responseData) => {
              if (responseData.status === 413) {
                throw new Error(
                  "Cannot import such a large CSV. Try again with a smaller payload",
                );
              }
            },
          );
          createdId = res.savedGroup.id;
        }
        mutateDefinitions({});
        await mutate?.();
        // Uploads happen on the group's page
        if (type === "remote" && createdId) {
          await router.push(`/saved-groups/${createdId}`);
        }
      })}
    >
      {current.id && (
        <SavedGroupDraftSelectorForChanges
          savedGroup={current as SavedGroupInterface}
          openRevisions={openRevisions}
          allRevisions={allRevisionsForLabel}
          mode={draftMode}
          setMode={setDraftMode}
          selectedDraftId={draftSelectedId}
          setSelectedDraftId={setDraftSelectedId}
          canAutoPublish={canAutoPublish}
          approvalRequired={isApprovalFlowRequired && !autoBypassApproval}
          metadataOnly={isMetadataOnlyRevisionFlow}
          alert={conflict.alert}
          alertActive={conflict.alertActive}
        />
      )}
      {conflict.callouts}
      {isEditBlocked && currentRevision && (
        <Callout status="warning" mb="4">
          <Text size="2">
            {`This revision is ${currentRevision.status} and cannot be edited. You can view it here in read-only mode.`}
          </Text>
        </Callout>
      )}
      {!editInfoOnly && !editConditionOnly && current.type === "condition" && (
        <>
          <LargeSavedGroupPerformanceWarning
            type="condition"
            {...largeSavedGroupSupport}
            openUpgradeModal={() => setUpgradeModal(true)}
          />
          <Text as="p" mb="4">
            Updating this group will automatically update any associated
            Features and Experiments.
          </Text>
        </>
      )}
      {current.id && editEnvironment ? (
        <EnvironmentUploadFields
          savedGroupId={current.id}
          environment={editEnvironment}
          defaultVersion={uploadBase.current.currentUploadVersion}
          choice={environmentChoice}
          setChoice={applyEnvironmentChoice}
        />
      ) : (
        current.id &&
        useUploadVersion !== undefined && (
          <UseUploadTargetFields
            savedGroupId={current.id}
            version={useUploadVersion}
            environmentOverrides={uploadBase.current.environmentOverrides}
            target={uploadTarget}
            setTarget={applyUploadTarget}
          />
        )
      )}
      <Flex direction="column" gap="4">
        {!editContentOnly && (
          <>
            <Field
              label={`${type === "list" ? "List" : "Group"} Name`}
              labelClassName="font-weight-bold"
              required
              {...form.register("groupName")}
              placeholder="e.g. beta-users or internal-team-members"
              containerStyle={flush}
            />
            <ConflictCallout field="groupName" />
            {showDescription || descriptionContested ? (
              <>
                <Field
                  label="Description"
                  labelClassName="font-weight-bold"
                  required={false}
                  textarea
                  maxLength={MAX_SAVED_GROUP_DESCRIPTION_LENGTH}
                  autoFocus={focusDescription}
                  value={form.watch("description")}
                  onChange={(e) => {
                    form.setValue("description", e.target.value);
                  }}
                  containerStyle={flush}
                />
                <ConflictCallout field="description" />
              </>
            ) : (
              <Box>
                <Link
                  onClick={(e) => {
                    e.preventDefault();
                    setShowDescription(true);
                  }}
                >
                  <Flex align="center" gap="1">
                    <PiPlus />
                    <Text weight="medium">Add a description</Text>
                  </Flex>
                </Link>
              </Box>
            )}
            <MultiSelectField
              legacyHeight
              label="Projects"
              labelClassName="font-weight-bold"
              placeholder={
                canCreateWithoutProject ? "All Projects" : "Select projects..."
              }
              value={selectedProjects}
              onChange={(projects) => form.setValue("projects", projects)}
              options={projectsOptions}
              sort={false}
              closeMenuOnSelect={true}
              containerStyle={flush}
            />
            <ConflictCallout field="projects" />
            {current.id && (
              <SelectOwner
                placeholder="Optional"
                value={form.watch("owner")}
                onChange={(v) => form.setValue("owner", v)}
                containerStyle={flush}
              />
            )}
            <ConflictCallout field="owner" />
          </>
        )}

        {!editInfoOnly &&
          !editUploadOnly &&
          (type === "condition" ? (
            <>
              <ConditionInput
                defaultValue={form.watch("condition") || ""}
                onChange={(v) => {
                  form.setValue("condition", v);
                }}
                project={selectedProjects[0] || ""}
                allowNestedSavedGroups={true}
                excludeSavedGroupId={current.id}
                // Seeds its own state from defaultValue, so a resolved conflict
                // has to remount it to show the value that was applied.
                key={`${conditionKey}-${conflict.renderKey}`}
              />
              <ConflictCallout field="condition" />
            </>
          ) : (
            <>
              <SelectField
                label="Attribute Key"
                labelClassName="font-weight-bold"
                required
                value={form.watch("attributeKey") || ""}
                disabled={!!current.attributeKey}
                onChange={(v) => form.setValue("attributeKey", v)}
                placeholder="Choose one..."
                options={attributeSchema
                  .filter((a) => !isInternalAttributeName(a.property))
                  .map((a) => ({
                    value: a.property,
                    label: a.property,
                  }))}
                isOptionDisabled={({ label }) => {
                  const attr = attributeSchema.find(
                    (attr) => attr.property === label,
                  );
                  if (!attr) return false;
                  return !isSupportedAttribute(attr);
                }}
                sort={false}
                formatOptionLabel={({ label }) => {
                  const attr = attributeSchema.find(
                    (attr) => attr.property === label,
                  );
                  if (!attr) return label;
                  const unsupported = !isSupportedAttribute(attr);
                  return (
                    <div className={clsx(unsupported ? "disabled" : "")}>
                      {label}
                      {unsupported && (
                        <span className="float-right">
                          <Tooltip
                            body={
                              type === "remote"
                                ? "Remote Groups need a string or number attribute."
                                : "The datatype for this attribute key isn't valid for ID Lists. Try using a Condition Group instead"
                            }
                            tipPosition="top"
                          >
                            unsupported datatype
                          </Tooltip>
                        </span>
                      )}
                    </div>
                  );
                }}
                helpText={
                  current.attributeKey && "This field cannot be edited."
                }
                containerStyle={flush}
              />
              {!current.id && type === "list" && (
                <IdListItemInput
                  values={form.watch("values") || []}
                  setValues={(newValues) => {
                    form.setValue("values", newValues);
                  }}
                  openUpgradeModal={() => setUpgradeModal(true)}
                  listAboveSizeLimit={listAboveSizeLimit}
                  bypassSizeLimit={adminBypassSizeLimit}
                  setBypassSizeLimit={setAdminBypassSizeLimit}
                  projects={form.watch("projects")}
                />
              )}
            </>
          ))}
      </Flex>
    </ModalStandard>
  );

  return upgradeModal ? (
    <UpgradeModal
      close={() => setUpgradeModal(false)}
      source="large-saved-groups"
      commercialFeature="large-saved-groups"
    />
  ) : (
    <ConflictProvider {...conflict.providerProps}>
      {modalContent}
    </ConflictProvider>
  );
};
export default SavedGroupForm;
