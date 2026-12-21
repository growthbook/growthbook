import { quantileSettingsValidator } from "shared/validators";
import { useForm } from "react-hook-form";
import { useRouter } from "next/router";
import { ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import omit from "lodash/omit";
import { Flex } from "@radix-ui/themes";
import {
  CreateFactMetricProps,
  FactMetricInterface,
  FactTableDefinition,
  CompoundSettings,
  FunnelSettings,
  RowFilter,
  UpdateFactMetricProps,
} from "shared/types/fact-table";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import {
  CreateFactMetricFormProps,
  fromFactMetricFormValues,
  getDefaultFactMetricProps,
  getFactMetricTrackProps,
  toFactMetricFormValues,
  validateFactMetricFormValues,
} from "@/services/metrics";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import track from "@/services/track";
import { useOrganizationMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import useOrgSettings from "@/hooks/useOrgSettings";
import useSessionStagedState from "@/hooks/useSessionStagedState";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import MetricEditor, {
  RailDetailsProps,
} from "@/components/FactTables/MetricEditor/MetricEditor";
import TemplateFieldMapping from "@/components/FactTables/MetricEditor/TemplateFieldMapping";
import { FactMetricSeed } from "@/components/FactTables/MetricEditor/templateMetric";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import {
  StagedChange,
  StagedChangesPopover,
} from "@/components/StagedEdits/StagedChanges";

import { createNavigationCancellation } from "./navigationCancellation";
import {
  comparableFormValues,
  getMetricChanges,
  fieldChanged,
  MetricChange,
  pickPaths,
  rebaseDraft,
  restorePaths,
  savedFormValues,
  UnsavedChangesProvider,
} from "./metricChanges";

type DefaultsContext = Pick<
  Parameters<typeof getDefaultFactMetricProps>[0],
  | "datasources"
  | "project"
  | "metricDefaults"
  | "settings"
  | "initialFactTable"
  | "initialRowFilters"
  | "initialDatasource"
>;

function buildFormDefaults(
  existing: FactMetricSeed | null,
  ctx: DefaultsContext,
): CreateFactMetricFormProps {
  return {
    ...toFactMetricFormValues(
      getDefaultFactMetricProps({
        ...ctx,
        // FactMetricSeed is deliberately a flat shape (see its own comment) -
        // Partial<FactMetricInterface> distributes over the real discriminated
        // union, which a still-unmapped template can't satisfy (its metricType
        // is real, but its numerator/factTableId isn't yet). The cast is safe:
        // getDefaultFactMetricProps only ever reads fields with `existing?.`,
        // same as this flat shape guarantees.
        existing: (existing ?? undefined) as
          | Partial<FactMetricInterface>
          | undefined,
        // managedBy is a top-level param, not read from `existing` - unlike
        // every other field, FactMetricModal always passes it explicitly
        // (FactMetricModal.tsx: managedBy: existing?.managedBy). Omitting it
        // defaults to "" regardless of the real value, so editing and saving
        // an official metric would silently strip its official status.
        managedBy: existing?.managedBy,
      }),
    ),
    // getDefaultFactMetricProps always returns null here (shared with
    // FactMetricModal, which tracks funnel steps in its own separate state
    // and never reads this field) - overlay the real value for this stack,
    // which puts funnelSettings on the form like every other field.
    funnelSettings: existing?.funnelSettings ?? null,
    compoundSettings: existing?.compoundSettings ?? null,
  };
}

function validateCompoundComponents(
  compoundSettings: CompoundSettings | null,
): void {
  if (!compoundSettings || compoundSettings.components.length < 2) {
    throw new Error("Compound metrics require at least 2 components");
  }
  if (compoundSettings.components.some((c) => !c.factTableId)) {
    throw new Error("Every component needs a Fact Table");
  }
}

// FunnelStepsInput has no equivalent to these - matches FactMetricModal's
// own funnel submit checks, which have no reset-rule equivalent either.
function validateFunnelSteps(funnelSettings: FunnelSettings | null): void {
  if (!funnelSettings || funnelSettings.steps.length < 2) {
    throw new Error("Funnel metrics require at least 2 steps");
  }
  for (const step of funnelSettings.steps) {
    if (!step.name.trim()) throw new Error("Every funnel step needs a name");
    if (!step.factTableId) {
      throw new Error("Every funnel step needs a Fact Table");
    }
  }
}

export default function MetricWorkspace({
  existing,
  duplicateFrom,
  initialFactTable,
  initialRowFilters,
  initialDatasource,
  isEditing,
  setIsEditing = () => {},
  mutate,
  onSaved,
  onCancel,
  ribbonEl,
  previewEl,
  source,
  railDetails = null,
  detailsOnly = false,
  onEditDetails = null,
  onEditType = null,
  onNameField,
}: {
  existing: FactMetricInterface | null;
  // Under the preview in the rail, for a saved metric's details.
  railDetails?: ((props: RailDetailsProps) => ReactNode) | null;
  // Only the description is editable, and only it is saved.
  detailsOnly?: boolean;
  // Opens details editing from a view-mode pencil; null without edit access.
  onEditDetails?: (() => void) | null;
  // Opens full editing from a view-mode pencil; null without edit access.
  onEditType?: (() => void) | null;
  // While editing, the name being edited and a way to change it, for the
  // page's title; null otherwise.
  onNameField?: (
    field: { value: string; set: (name: string) => void } | null,
  ) => void;
  // Seeds defaults for a brand-new metric (create payload, not update) -
  // distinct from `existing`, which also decides POST vs PUT. Partial since
  // a metric template has no id/owner/tags/etc. of its own yet. When its
  // numerator has no factTableId, it's an incomplete template seed rather
  // than a real duplicate - TemplateFieldMapping completes it before this
  // form ever renders (see needsMapping below).
  duplicateFrom?: FactMetricSeed | null;
  // Pre-selects a fact table for a brand-new metric with no existing/
  // duplicateFrom data of its own to seed from (e.g. "Add Metric" from a
  // fact table's own page) - existing/duplicateFrom's own fact table always
  // wins when either is set.
  initialFactTable?: FactTableDefinition | null;
  // Seeds initialFactTable's row filters (e.g. the event a metric was
  // started from).
  initialRowFilters?: RowFilter[];
  // Pre-selects a data source for a brand-new metric (e.g. "Add" from a data
  // source's own page). initialFactTable's data source wins when both are set.
  initialDatasource?: string;
  isEditing: boolean;
  setIsEditing?: (value: boolean) => void;
  mutate: () => Promise<unknown>;
  onSaved?: (metric: FactMetricInterface) => void | Promise<unknown>;
  onCancel?: () => void;
  // Where the save ribbon goes: the page's footer.
  ribbonEl: HTMLElement | null;
  // Where the preview goes: the page's right rail.
  previewEl: HTMLElement | null;
  // Tracking source, matching what FactMetricModal reports for the same
  // entry point.
  source: string;
}) {
  const { datasources, project, getFactTableById, getDatasourceById } =
    useDefinitions();
  const { apiCall } = useAuth();
  const { metricDefaults } = useOrganizationMetricDefaults();
  const settings = useOrgSettings();

  const defaultsCtx = {
    datasources,
    project,
    metricDefaults,
    settings,
    initialFactTable: initialFactTable ?? undefined,
    initialRowFilters,
    initialDatasource,
  };
  const seedSource = existing ?? duplicateFrom ?? null;

  const form = useForm<CreateFactMetricFormProps>({
    defaultValues: buildFormDefaults(seedSource, defaultsCtx),
  });
  const metricType = form.watch("metricType");
  const name = form.watch("name");
  useEffect(() => {
    // The title shows each keystroke at once, so its field keeps the caret.
    const set = (next: string) => {
      form.setValue("name", next);
      onNameField?.({ value: next, set });
    };
    onNameField?.(isEditing ? { value: name, set } : null);
    return () => onNameField?.(null);
  }, [isEditing, name, onNameField, form]);
  const numeratorTable = form.watch("numerator.factTableId");
  const denominatorTable = form.watch("denominator.factTableId");
  const funnelSteps = form.watch("funnelSettings.steps");
  const compoundComponents = form.watch("compoundSettings.components");
  const hasFactTables =
    metricType === "funnel"
      ? !!funnelSteps?.length && funnelSteps.every((step) => !!step.factTableId)
      : metricType === "compound"
        ? !!compoundComponents?.length &&
          compoundComponents.every((c) => !!c.factTableId)
        : !!numeratorTable && (metricType !== "ratio" || !!denominatorTable);
  const [error, setError] = useState<string | null>(null);
  // The error shows above the form, so bring it into view on a failed save.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const existingId = existing?.id;
  const existingType = existing?.metricType;
  // The page still emits the "... Fact Metric Modal" events because analytics
  // depends on those event names.
  useEffect(() => {
    if (!isEditing) return;
    if (existingId) {
      track("Viewed Edit Fact Metric Modal", {
        type: existingType,
        source,
        flow: "page",
      });
    } else {
      track("Viewed Create Fact Metric Modal", { source, flow: "page" });
    }
  }, [existingId, existingType, isEditing, source]);
  // Definition-can't-be-represented is a rare edge case (existing metrics
  // with a legacy sketch aggregation, mostly) - true is the correct default
  // for the overwhelmingly common case (a fresh create, or an ordinary
  // existing metric) while MetricEditor's own effect reports the real value.
  const [representable, setRepresentable] = useState(true);
  const saveBlockedReason =
    existing && !name.trim()
      ? "Enter a name"
      : detailsOnly
        ? null
        : !representable
          ? "This definition can't be edited here"
          : !hasFactTables
            ? "Choose a fact table for each part"
            : null;
  // A duplicateFrom with a real (non-null - a funnel duplicate's is null,
  // not this) numerator but no factTableId is an incomplete template seed:
  // nothing else ever constructs one - existing is always a real stored
  // metric, and a plain duplicate always copies a real fact table. Captured
  // once at mount, not derived from the form's own live value: a brand-new
  // metric with no seed at all *also* starts with an empty factTableId, so
  // this only means "map first" when there was a seed to begin with.
  const [needsMapping, setNeedsMapping] = useState(
    () => !!duplicateFrom?.numerator && !duplicateFrom.numerator.factTableId,
  );

  // Unsaved-changes guard. Snapshots skip unfilled inline-filter prompts,
  // which MetricEditor adds on its own when editing starts.
  const router = useRouter();
  const baseline = useRef("");
  // The same, as values, to list and mark what changed.
  const [baselineValues, setBaselineValues] =
    useState<CreateFactMetricFormProps | null>(null);
  const leaving = useRef(false);
  // Runs once the user confirms they want to drop unsaved changes.
  const [confirmLeave, setConfirmLeave] = useState<(() => void) | null>(null);
  const snapshot = () =>
    JSON.stringify(savedFormValues(comparableFormValues(form.getValues())));
  const resetBaseline = (base = comparableFormValues(form.getValues())) => {
    baseline.current = JSON.stringify(savedFormValues(base));
    setBaselineValues(base);
  };
  const isDirty = () => !leaving.current && snapshot() !== baseline.current;

  // A saved metric's unsaved edits wait in the session, so leaving the page
  // keeps them instead of asking first.
  const [draft, setDraft, clearDraft] = useSessionStagedState<{
    values: CreateFactMetricFormProps;
    base: CreateFactMetricFormProps;
  } | null>(existing ? `factMetricEdits:${existing.id}:values` : null, null);
  const stopEditing = () => {
    clearDraft();
    setIsEditing(false);
  };
  useEffect(() => {
    if (!isEditing || !existing || !baselineValues) return;
    const { unsubscribe } = form.watch(() => {
      if (isDirty())
        setDraft({ values: form.getValues(), base: baselineValues });
      else clearDraft();
    });
    return unsubscribe;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing, existing, baselineValues]);

  useEffect(() => {
    if (!isEditing) return;
    leaving.current = false;
    if (draft) {
      // Saved again since the draft began, it carries only its own edits over.
      const current = comparableFormValues(form.getValues());
      const stale =
        JSON.stringify(savedFormValues(draft.base)) !==
        JSON.stringify(savedFormValues(current));
      form.reset(
        stale ? rebaseDraft(draft.base, draft.values, current) : draft.values,
      );
      resetBaseline(stale ? current : draft.base);
    } else {
      resetBaseline();
    }
    // The session keeps a saved metric's edits across pages and reloads, not
    // a closed tab.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    if (existing) {
      return () => window.removeEventListener("beforeunload", onBeforeUnload);
    }
    const cancellation = createNavigationCancellation();
    const onRouteChangeStart = (url: string, options: { shallow: boolean }) => {
      if (!isDirty()) return;
      setConfirmLeave(() => () => {
        leaving.current = true;
        router.push(url);
      });
      router.events.emit("routeChangeError", cancellation.error, url, options);
      // Next's pages router only cancels a route change when a handler throws.
      throw cancellation.error;
    };
    router.events.on("routeChangeStart", onRouteChangeStart);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      router.events.off("routeChangeStart", onRouteChangeStart);
      cancellation.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing, router.events]);

  function resync(source: FactMetricSeed | null) {
    form.reset(buildFormDefaults(source, defaultsCtx));
    resetBaseline();
  }

  // useForm's defaultValues are only read once, at mount - view mode would
  // otherwise keep showing whatever `existing` looked like when the page
  // first loaded, even after an out-of-band update (e.g. "Convert to
  // Official Metric" on [fmid].tsx, which PUTs and calls mutateDefinitions()
  // without going through this form at all). Re-sync whenever the saved
  // metric changes while not actively editing; skipped while editing so an
  // unrelated mutateDefinitions() elsewhere doesn't clobber in-progress edits.
  useEffect(() => {
    if (isEditing) return;
    resync(seedSource);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedSource, isEditing]);

  async function handleSave() {
    if (existing && detailsOnly) {
      const details: UpdateFactMetricProps = {
        name: form.getValues("name"),
        description: form.getValues("description"),
      };
      await apiCall(`/fact-metrics/${existing.id}`, {
        method: "PUT",
        body: JSON.stringify(details),
      });
      track(
        "Edit Fact Metric",
        getFactMetricTrackProps(existing, source, "page"),
      );
      await mutate();
      stopEditing();
      return;
    }
    const values = fromFactMetricFormValues(form.getValues());
    validateFactMetricFormValues(values);
    // Save calls form.getValues() directly, not a native form submit, so the
    // Name field's `required` attribute (HTML5 constraint validation) never
    // runs - check it explicitly instead.
    if (!values.name.trim()) throw new Error("Name is required");
    if (
      values.metricType === "quantile" &&
      !quantileSettingsValidator.safeParse(values.quantileSettings).success
    ) {
      throw new Error("Enter a percentile greater than 0 and less than 1.");
    }
    const isFunnel = values.metricType === "funnel";
    const isCompound = values.metricType === "compound";
    if (isFunnel) validateFunnelSteps(values.funnelSettings);
    if (isCompound) validateCompoundComponents(values.compoundSettings);

    const payload = savedFormValues(values);

    if (existing) {
      const updatePayload = omit(payload, [
        "datasource",
      ]) as UpdateFactMetricProps;
      await apiCall(`/fact-metrics/${existing.id}`, {
        method: "PUT",
        body: JSON.stringify(updatePayload),
      });
      track(
        "Edit Fact Metric",
        getFactMetricTrackProps(payload, source, "page"),
      );
      // Await so view mode doesn't resync from the pre-edit metric.
      await mutate();
      stopEditing();
    } else {
      // New metrics have no Projects field of their own yet (matches
      // FactMetricModal's own create payload) - default to the numerator
      // fact table's projects, falling back to the datasource's.
      const primaryFactTable = isFunnel
        ? getFactTableById(values.funnelSettings?.steps[0]?.factTableId ?? "")
        : isCompound
          ? getFactTableById(
              values.compoundSettings?.components[0]?.factTableId ?? "",
            )
          : getFactTableById(values.numerator.factTableId);
      const datasource = getDatasourceById(values.datasource);
      const createPayload = {
        ...payload,
        projects: primaryFactTable?.projects || datasource?.projects || [],
      } as CreateFactMetricProps;
      const res = await apiCall<{ factMetric: FactMetricInterface }>(
        "/fact-metrics",
        {
          method: "POST",
          body: JSON.stringify(createPayload),
        },
      );
      track(
        "Create Fact Metric",
        getFactMetricTrackProps(payload, source, "page"),
      );
      // Await so the metric page can find the new metric on arrival.
      await mutate();
      leaving.current = true;
      try {
        await onSaved?.(res.factMetric);
      } finally {
        leaving.current = false;
      }
    }
  }

  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    setError(null);
    try {
      await handleSave();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const values = comparableFormValues(form.watch());
  const changes =
    isEditing && baselineValues ? getMetricChanges(baselineValues, values) : [];
  const [changesOpen, setChangesOpen] = useState(false);
  const changed = (...paths: string[]) =>
    isEditing && !!existing && !!baselineValues
      ? fieldChanged(baselineValues, values, paths)
      : false;
  const reviewChange = (change: MetricChange) =>
    baselineValues
      ? {
          before: pickPaths(savedFormValues(baselineValues), change.paths),
          after: pickPaths(savedFormValues(values), change.paths),
        }
      : null;
  function discardChange(change: MetricChange) {
    if (!baselineValues) return;
    form.reset(restorePaths(form.getValues(), baselineValues, change.paths));
  }

  function handleDiscard() {
    if (isDirty()) setConfirmLeave(() => discard);
    else discard();
  }

  function discard() {
    if (onCancel) {
      leaving.current = true;
      onCancel();
      return;
    }
    resync(seedSource);
    setError(null);
    stopEditing();
  }

  // A template with no fact table yet: complete the seed before showing the
  // normal edit form at all. onMapped resyncs the form with the completed
  // seed and drops into the ordinary edit view - no separate page-level
  // "mapped" state needed. duplicateFrom.numerator is re-checked here (not
  // just via needsMapping, a boolean) so TypeScript narrows it to a real,
  // non-null ColumnRef before it's handed to TemplateFieldMapping.
  if (needsMapping && duplicateFrom?.numerator) {
    return (
      <TemplateFieldMapping
        template={{ ...duplicateFrom, numerator: duplicateFrom.numerator }}
        onCancel={discard}
        onMapped={(mapped) => {
          resync(mapped);
          setNeedsMapping(false);
        }}
      />
    );
  }

  const leaveDialog = confirmLeave && (
    <ConfirmDialog
      title="Discard unsaved changes?"
      content="Your changes to this metric will be lost."
      yesText="Discard"
      noText="Keep editing"
      color="red"
      onConfirm={() => {
        setConfirmLeave(null);
        confirmLeave();
      }}
      onCancel={() => setConfirmLeave(null)}
    />
  );

  const ribbon = (
    <StagedEditsBar
      changes={
        !existing ? (
          <Text weight="medium">New Fact Metric</Text>
        ) : changes.length ? (
          <StagedChangesPopover
            open={changesOpen}
            onOpenChange={setChangesOpen}
            count={changes.length}
          >
            {changes.map((change) => (
              <StagedChange
                key={change.id}
                label={change.label}
                review={reviewChange(change)}
                discard={() => discardChange(change)}
                keepMine={null}
                incompatible={null}
                saving={saving}
              />
            ))}
          </StagedChangesPopover>
        ) : (
          <Text color="text-mid">No unsaved changes</Text>
        )
      }
      saving={saving}
      notes={
        saveBlockedReason ? (
          <HelperText status="warning" size="sm">
            {saveBlockedReason}
          </HelperText>
        ) : null
      }
      saveDisabled={!!saveBlockedReason}
      onDiscard={handleDiscard}
      onSave={save}
    />
  );

  return (
    <Flex direction="column" gap="3">
      {leaveDialog}
      {isEditing && ribbonEl && createPortal(ribbon, ribbonEl)}
      {error && (
        <Callout ref={errorRef} status="error">
          {error}
        </Callout>
      )}
      <UnsavedChangesProvider value={changed}>
        <MetricEditor
          onEditDetails={onEditDetails}
          onEditType={onEditType}
          existingMetric={existing}
          form={form}
          canEdit={isEditing && !detailsOnly}
          railDetails={railDetails}
          canEditDetails={isEditing}
          onRepresentableChange={setRepresentable}
          previewEl={previewEl}
          editBaseline={baselineValues}
        />
      </UnsavedChangesProvider>
    </Flex>
  );
}
