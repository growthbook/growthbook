import { Revision, applyTopLevelPatchOps } from "shared/enterprise";
import { SavedGroupInterface } from "shared/types/saved-group";
import { ApiSavedGroupUpload } from "shared/validators";
import { getUsedUploadVersions } from "shared/util";
import useApi from "@/hooks/useApi";
import SavedGroupDraftSelectorForChanges from "@/components/SavedGroups/SavedGroupDraftSelectorForChanges";
import { RevisionDiffConfig } from "./useRevisionDiff";
import RevertModal from "./RevertModal";

// Fields a saved-group revert can restore (mirrors the live + ops merge
// semantics — `archived` is handled separately via an explicit opt-in).
const REVERTABLE_FIELDS = [
  "groupName",
  "owner",
  "values",
  "condition",
  "description",
  "projects",
  "currentUploadVersion",
  "environmentOverrides",
] as const satisfies readonly (keyof SavedGroupInterface)[];

export interface Props {
  savedGroup: SavedGroupInterface;
  revision: Revision;
  allRevisions: Revision[];
  diffConfig: RevisionDiffConfig<SavedGroupInterface>;
  revertsBypassApproval: boolean;
  approvalRequired: boolean;
  canBypassApproval: boolean;
  canRevert: boolean;
  canLandRevert?: boolean;
  // Per-target: restoring an older snapshot can relocate the entity, so the
  // destination has to be re-derived for whichever target the picker lands on.
  canLandRevertForTarget?: (targetRevision: Revision) => boolean;
  canLandArchive?: boolean;
  canDraft: boolean;
  close: () => void;
  onRevisionCreated: (revision: Revision) => void;
}

// Thin wrapper around the entity-agnostic RevertModal.
export default function SavedGroupRevertModal({ savedGroup, ...rest }: Props) {
  // The upload versions the revisions a revert can restore use
  const targetVersions = [
    ...new Set(
      rest.allRevisions.flatMap((r) => {
        const state = applyTopLevelPatchOps(
          r.target.snapshot,
          r.target.proposedChanges,
        );
        return getUsedUploadVersions(state as Partial<SavedGroupInterface>);
      }),
    ),
  ];
  // Deleted uploads aren't returned
  const { data: uploadsData } = useApi<{
    uploads: ApiSavedGroupUpload[];
    total: number;
  }>(
    `/saved-groups/${savedGroup.id}/uploads?limit=100&versions=${targetVersions.join(",")}`,
    { shouldRun: () => targetVersions.length > 0 },
  );

  // A remote group can only use a valid upload that still exists
  const getTargetProblem = (target: SavedGroupInterface) => {
    if (!uploadsData) return null;
    const { uploads, total } = uploadsData;
    for (const version of getUsedUploadVersions(target)) {
      const upload = uploads.find((u) => u.version === version);
      if (!upload) {
        // Past the first page of results, the server checks it on restore
        if (total > uploads.length) continue;
        return `This revision uses upload version ${version}, which has been deleted, so it can't be restored.`;
      }
      if (upload.status.type !== "valid") {
        return `This revision uses upload version ${version}, which isn't valid, so it can't be restored.`;
      }
    }
    return null;
  };

  // Neither field can be cleared, so reverting keeps the current values
  const getTargetWarning = (target: SavedGroupInterface) =>
    target.currentUploadVersion === undefined &&
    savedGroup.currentUploadVersion !== undefined
      ? `This revision is from before the group used an upload. Reverting keeps upload version ${savedGroup.currentUploadVersion}.`
      : target.environmentOverrides === undefined &&
          Object.keys(savedGroup.environmentOverrides ?? {}).length
        ? "This revision is from before environments had their own uploads. Reverting keeps each environment's current upload."
        : null;

  return (
    <RevertModal<SavedGroupInterface>
      liveEntity={savedGroup}
      revertableFields={REVERTABLE_FIELDS}
      getTargetProblem={getTargetProblem}
      getTargetWarning={getTargetWarning}
      apiPathBase="/saved-groups"
      renderDraftSelector={({
        mode,
        setMode,
        canAutoPublish,
        approvalRequired,
      }) => (
        <SavedGroupDraftSelectorForChanges
          savedGroup={savedGroup}
          openRevisions={[]}
          allRevisions={rest.allRevisions}
          mode={mode}
          setMode={setMode}
          selectedDraftId={null}
          setSelectedDraftId={() => undefined}
          canAutoPublish={canAutoPublish}
          approvalRequired={approvalRequired}
          hideExisting
          defaultExpanded
          triggerPrefix="Revert will be"
        />
      )}
      {...rest}
    />
  );
}
