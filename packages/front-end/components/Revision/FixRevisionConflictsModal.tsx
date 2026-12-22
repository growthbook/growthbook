import { useState, useMemo } from "react";
import {
  Revision,
  checkMergeConflicts,
  Conflict,
  mergeNestedBranch,
  normalizeProposedChanges,
  patchOpsToPartial,
  getRevisionUpdatableFields,
} from "shared/enterprise";
import { isEqual } from "lodash";
import type { MergeStrategy } from "shared/util";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import HelperText from "@/ui/HelperText";
import ConflictCard, {
  ConflictIntro,
  readsAsChanges,
} from "@/components/Reviews/ConflictCard";
import { fieldTitle } from "@/components/ReviewRequests/fieldChanges";

export interface Props {
  revision: Revision;
  currentState: Record<string, unknown>;
  close: () => void;
  mutate: () => void | Promise<void>;
  // Called with the server's updated revision immediately after a successful
  // rebase, so the parent can update its view without waiting for the
  // background refetch (new activity entry, demoted approvals, etc.).
  onRebased?: (revision: Revision) => void;
}

export default function FixRevisionConflictsModal({
  revision,
  currentState,
  close,
  mutate,
  onRebased,
}: Props) {
  const { apiCall } = useAuth();

  const [raw, setRaw] = useState(false);
  const [strategies, setStrategies] = useState<Record<string, MergeStrategy>>(
    {},
  );

  const baseSnapshot = revision.target.snapshot as Record<string, unknown>;
  const proposedChanges = normalizeProposedChanges(
    revision.target.proposedChanges,
  );
  const liveSnapshot = currentState;

  // Raw output of checkMergeConflicts. We send this (not the wrapper below) as
  // the optimistic-lock payload to /rebase, because the server recomputes the
  // same shape and compares via JSON.stringify — the two must match byte-for-byte.
  const rawConflictCheck = useMemo(
    () =>
      checkMergeConflicts(
        baseSnapshot,
        liveSnapshot,
        proposedChanges,
        // Scope to mergeable fields so a non-updatable field (e.g. a config's
        // scopedOverrides, excluded from the snapshot) can't render a phantom
        // conflict. Must match the server's rebase recompute (same allowlist) so
        // the optimistic-lock payload below still matches byte-for-byte.
        getRevisionUpdatableFields(revision.target.type),
      ),
    [baseSnapshot, liveSnapshot, proposedChanges, revision.target.type],
  );

  const mergeResult = useMemo(() => {
    const proposedAsPartial =
      patchOpsToPartial<Record<string, unknown>>(proposedChanges);

    const conflicts = rawConflictCheck.conflicts || [];
    const resolvedChanges: Record<string, unknown> = { ...liveSnapshot };
    const unresolvedConflicts: Conflict[] = [];

    conflicts.forEach((conflict) => {
      const strategy = strategies[conflict.field];
      if (strategy === "overwrite") {
        // `undefined` marks a remove-op; `null` is a real proposed value.
        if (conflict.proposedValue !== undefined) {
          resolvedChanges[conflict.field] = conflict.proposedValue;
        }
      } else if (strategy === "discard") {
        // As the server rebases: a nested branch keeps the draft's settings
        // that don't collide with live.
        const nested = mergeNestedBranch(
          conflict.field,
          conflict.baseValue,
          conflict.liveValue,
          conflict.proposedValue,
          "live",
        );
        if (nested) resolvedChanges[conflict.field] = nested.merged;
      } else {
        unresolvedConflicts.push(conflict);
      }
    });

    // Include non-conflicting proposed changes, re-based onto live per setting.
    Object.entries(proposedAsPartial).forEach(([field, value]) => {
      if (value !== undefined && !conflicts.find((c) => c.field === field)) {
        const nested = mergeNestedBranch(
          field,
          baseSnapshot[field],
          liveSnapshot[field],
          value,
          "proposed",
        );
        resolvedChanges[field] = nested ? nested.merged : value;
      }
    });

    // Calculate new proposed changes relative to live state
    const newProposedChanges: Record<string, unknown> = {};
    Object.keys(resolvedChanges).forEach((field) => {
      const value = resolvedChanges[field];
      if (value !== undefined && !isEqual(value, liveSnapshot[field])) {
        newProposedChanges[field] = value;
      }
    });

    return {
      success: unresolvedConflicts.length === 0,
      conflicts,
      resolvedChanges:
        unresolvedConflicts.length === 0 ? resolvedChanges : undefined,
      newProposedChanges:
        unresolvedConflicts.length === 0 ? newProposedChanges : undefined,
    };
  }, [
    baseSnapshot,
    liveSnapshot,
    proposedChanges,
    rawConflictCheck,
    strategies,
  ]);

  const hasChanges =
    mergeResult.newProposedChanges &&
    Object.keys(mergeResult.newProposedChanges).length > 0;

  if (!mergeResult.conflicts.length) return null;

  return (
    <ModalStandard
      open={true}
      trackingEventModalType="resolve-revision-conflicts"
      header="Resolve conflicts"
      submit={async () => {
        let res: { revision?: Revision };
        try {
          res = await apiCall<{ revision: Revision }>(
            `/revision/${revision.id}/rebase`,
            {
              method: "POST",
              body: JSON.stringify({
                // Must match the server's checkMergeConflicts() output exactly,
                // not the wrapper mergeResult object used for UI state above.
                mergeResultSerialized: JSON.stringify(rawConflictCheck),
                strategies,
              }),
            },
          );
        } catch (e) {
          await mutate();
          throw e;
        }
        // Apply the server's updated revision immediately — the background
        // refetch can take a beat, and the timeline/review states should
        // reflect the rebase as soon as the modal closes.
        if (res?.revision) onRebased?.(res.revision);
        await mutate();
      }}
      cta="Update draft"
      close={close}
      size="max"
      ctaEnabled={mergeResult.success}
      ctaDisabledReason="Resolve all conflicts first"
      aboveFooterContent={
        mergeResult.success && !hasChanges ? (
          <HelperText status="info" size="sm">
            With these choices, your draft is the same as live
          </HelperText>
        ) : undefined
      }
    >
      <ConflictIntro
        count={mergeResult.conflicts.length}
        raw={raw}
        setRaw={
          mergeResult.conflicts.some((c) =>
            readsAsChanges({
              field: c.field,
              base: c.baseValue,
              live: c.liveValue,
              draft: c.proposedValue,
            }),
          )
            ? setRaw
            : undefined
        }
        keepAll={(choice) =>
          setStrategies(
            Object.fromEntries(
              mergeResult.conflicts.map((c) => [c.field, choice]),
            ),
          )
        }
      />
      <Flex direction="column" gap="4">
        {mergeResult.conflicts.map((conflict) => (
          <ConflictCard
            key={conflict.field}
            title={fieldTitle(conflict.field)}
            field={conflict.field}
            raw={raw}
            base={conflict.baseValue}
            live={conflict.liveValue}
            draft={conflict.proposedValue}
            choice={strategies[conflict.field] || ""}
            setChoice={(choice) =>
              setStrategies({ ...strategies, [conflict.field]: choice })
            }
          />
        ))}
      </Flex>
    </ModalStandard>
  );
}
