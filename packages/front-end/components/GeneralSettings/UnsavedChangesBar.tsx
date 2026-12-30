import { useCallback, useState } from "react";
import SavedToast from "@/components/StagedEdits/SavedToast";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import {
  StagedChange,
  StagedChangesPopover,
} from "@/components/StagedEdits/StagedChanges";
import HelperText from "@/ui/HelperText";
import { useSettingsForm } from "./SettingsFormProvider";

// Only on General; Organization pages save as you go.
export default function UnsavedChangesBar() {
  const {
    dirtyCount,
    changes,
    savedCount,
    setSavedCount,
    submitError,
    setSubmitError,
    save,
    discard,
  } = useSettingsForm();
  const [saving, setSaving] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);

  const clearSaved = useCallback(() => setSavedCount(0), [setSavedCount]);

  return (
    <>
      <SavedToast
        message={
          savedCount
            ? `Saved ${savedCount} change${savedCount === 1 ? "" : "s"}`
            : null
        }
        covered={dirtyCount > 0}
        onDone={clearSaved}
      />
      {dirtyCount > 0 && (
        <StagedEditsBar
          pinned
          changes={
            <StagedChangesPopover
              open={changesOpen}
              onOpenChange={setChangesOpen}
              count={dirtyCount}
            >
              {changes.map((c) => (
                <StagedChange
                  key={c.id}
                  label={c.label}
                  review={c}
                  discard={c.discard}
                  keepMine={null}
                  incompatible={null}
                  saving={saving}
                />
              ))}
            </StagedChangesPopover>
          }
          notes={
            submitError && <HelperText status="error">{submitError}</HelperText>
          }
          saving={saving}
          onDiscard={discard}
          onSave={async () => {
            setSaving(true);
            try {
              await save();
            } catch (e) {
              setSubmitError(
                e instanceof Error ? e.message : "The settings weren't saved.",
              );
            } finally {
              setSaving(false);
            }
          }}
        />
      )}
    </>
  );
}
