import { ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { Box } from "@radix-ui/themes";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import {
  getClusterSubUnitIdentifierTypes,
  getExposureQueryIdentifierTypes,
  isManagedWarehouse,
  getHashAttributeIdentifierTypeMap,
  getSelectableIdentifierTypes,
} from "shared/util";
import { PiInfo, PiWarningFill } from "react-icons/pi";
import {
  AssignmentQueryNotice,
  getDefaultIdentifierType,
  getExposureQueriesInScope,
  getGroupedIdentifierTypeOptions,
  getIdentifierTypeForHashAttribute,
  hasAssignmentQueries,
  isExposureQueryUnavailable,
  isIdentifierUndeclared,
  SavedAssignmentSelection,
  UNAVAILABLE_ASSIGNMENT_QUERY_LABEL,
} from "@/services/datasources";
import SelectField, {
  GroupedValue,
  SingleValue,
} from "@/components/Forms/SelectField";
import Tooltip from "@/components/Tooltip/Tooltip";
import UiTooltip from "@/ui/Tooltip";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useUser } from "@/services/UserContext";
import HelperText from "@/ui/HelperText";
import SetupFieldRow from "@/components/Experiment/TabbedPage/SetupFieldRow";

type Selection = {
  exposureQueryId: string | undefined;
  identifierType: string | undefined;
  identifierTypes: string[];
  groupedIdentifierTypes: (GroupedValue | SingleValue)[];
  exposureQueryOptions: SingleValue[];
  /** A kept selection the current scope or query no longer allows. */
  outOfScope: boolean;
  /** A kept selection whose query no longer declares its identifier. */
  identifierUndeclared: boolean;
  /** A kept selection whose query the user can't see, or that was deleted. */
  unavailable: boolean;
  /** A Holdout's Projects; empty means it covers all Projects. */
  holdoutProjects: string[] | undefined;
  hasExposureQueries: boolean;
  setExposureQueryId: (exposureQueryId: string) => void;
  changeIdentifierType: (identifierType: string) => void;
};

export function useAssignmentQuerySelection({
  datasource,
  project,
  holdoutProjects,
  hashAttribute,
  exposureQueryId,
  identifierType,
  setExposureQueryId,
  setIdentifierType,
  autoRepair = true,
  savedSelection = null,
  copiedIdentifierType,
  useHashAttribute = true,
}: {
  datasource: DataSourceInterfaceWithParams | null | undefined;
  project: string | undefined;
  /** A holdout's Projects, which the query must all cover. Overrides `project`. */
  holdoutProjects?: string[];
  hashAttribute: string | undefined;
  exposureQueryId: string | undefined;
  identifierType: string | undefined;
  setExposureQueryId: (exposureQueryId: string) => void;
  setIdentifierType: (identifierType: string | undefined) => void;
  /**
   * New records repair an invalid selection as inputs change; existing records
   * must not have saved settings rewritten on load.
   */
  autoRepair?: boolean;
  /**
   * An existing record's saved selection. Keeps a drifted selection listed so
   * the record shows what it uses, and lets its saved query stay while the
   * user can't see it, as long as the saved Data Source is still selected.
   */
  savedSelection?: SavedAssignmentSelection | null;
  /**
   * Group and follow the hash attribute. Off when that control isn't shown,
   * so the list isn't split into "Matches hash attribute".
   */
  useHashAttribute?: boolean;
  /**
   * A copy's source identifier. Repair keeps it when some query declares it,
   * else leaves the identifier for the user to choose instead of defaulting,
   * since a different identifier measures different units.
   */
  copiedIdentifierType?: string;
}): Selection {
  const keepCurrentSelection = !!savedSelection;
  const keptQueryId = keepCurrentSelection ? exposureQueryId : undefined;
  const scopedQueries = useMemo(
    () =>
      datasource
        ? getExposureQueriesInScope(datasource, project, holdoutProjects)
        : [],
    [datasource, project, holdoutProjects],
  );
  const keptQuery = keptQueryId
    ? datasource?.settings?.queries?.exposure?.find((q) => q.id === keptQueryId)
    : undefined;
  const outOfScope =
    !!keptQuery && !scopedQueries.some((q) => q.id === keptQuery.id);
  const identifierUndeclared = isIdentifierUndeclared(
    keptQuery,
    identifierType,
  );
  const unavailable = isExposureQueryUnavailable(
    datasource,
    keptQueryId,
    savedSelection,
  );
  const exposureQueries = useMemo(
    () =>
      keptQuery && outOfScope ? [...scopedQueries, keptQuery] : scopedQueries,
    [scopedQueries, keptQuery, outOfScope],
  );
  const hashAttributeIdentifierTypeMap = useMemo(
    () =>
      useHashAttribute
        ? getHashAttributeIdentifierTypeMap(datasource)
        : new Map<string, string[]>(),
    [useHashAttribute, datasource],
  );
  const identifierTypes = useMemo(() => {
    const selectable = getSelectableIdentifierTypes(exposureQueries);
    return keepCurrentSelection &&
      identifierType &&
      !selectable.includes(identifierType)
      ? [...selectable, identifierType]
      : selectable;
  }, [exposureQueries, keepCurrentSelection, identifierType]);
  const groupedIdentifierTypes = useMemo(
    () =>
      getGroupedIdentifierTypeOptions({
        identifierTypes,
        hashAttributeIdentifierTypeMap,
        hashAttribute,
      }),
    [identifierTypes, hashAttributeIdentifierTypeMap, hashAttribute],
  );
  const exposureQueryOptions = useMemo(() => {
    const options = exposureQueries
      .filter(
        (query) =>
          query.id === keptQueryId ||
          !identifierType ||
          getExposureQueryIdentifierTypes(query).includes(identifierType),
      )
      .map((query) => ({ label: query.name, value: query.id }));
    return unavailable && keptQueryId
      ? [
          ...options,
          { label: UNAVAILABLE_ASSIGNMENT_QUERY_LABEL, value: keptQueryId },
        ]
      : options;
  }, [exposureQueries, identifierType, keptQueryId, unavailable]);

  const changeIdentifierType = useCallback(
    (value: string) => {
      if (value === identifierType) return;
      setIdentifierType(value);
      const current = exposureQueries.find((q) => q.id === exposureQueryId);
      if (
        !current ||
        !getExposureQueryIdentifierTypes(current).includes(value)
      ) {
        setExposureQueryId(
          exposureQueries.find((q) =>
            getExposureQueryIdentifierTypes(q).includes(value),
          )?.id ?? "",
        );
      }
    },
    [
      identifierType,
      exposureQueryId,
      exposureQueries,
      setIdentifierType,
      setExposureQueryId,
    ],
  );

  /**
   * For a record saved before identifiers were stored, the shown identifier is
   * resolved rather than stored; commit it along with a new query so the save
   * keeps it.
   */
  const selectExposureQueryId = useCallback(
    (value: string) => {
      if (value !== exposureQueryId && identifierType) {
        setIdentifierType(identifierType);
      }
      setExposureQueryId(value);
    },
    [exposureQueryId, identifierType, setIdentifierType, setExposureQueryId],
  );

  // A hash attribute switch means the units changed, so follow it to a linked
  // identifier. The first value is the loaded one, not a switch, so saved
  // selections are left alone, as is an unavailable one.
  const previousHashAttributeRef = useRef(hashAttribute);
  useEffect(() => {
    const previous = previousHashAttributeRef.current;
    previousHashAttributeRef.current = hashAttribute;
    if (!previous || previous === hashAttribute || unavailable) return;
    const next = getIdentifierTypeForHashAttribute({
      identifierTypes,
      hashAttributeIdentifierTypeMap,
      hashAttribute,
      currentIdentifierType: identifierType,
    });
    if (next) changeIdentifierType(next);
  }, [
    hashAttribute,
    identifierTypes,
    hashAttributeIdentifierTypeMap,
    identifierType,
    changeIdentifierType,
    unavailable,
  ]);

  // Repair the identifier before the query; selectable queries depend on it.
  // Only write a value that differs: the setters re-render the form, which
  // can re-run this effect, so writing an unchanged value loops forever.
  useEffect(() => {
    if (!autoRepair) return;
    if (!identifierType || !identifierTypes.includes(identifierType)) {
      if (copiedIdentifierType !== undefined) {
        const kept = identifierTypes.includes(copiedIdentifierType)
          ? copiedIdentifierType
          : undefined;
        if (kept !== identifierType) setIdentifierType(kept);
        return;
      }
      const defaultIdentifierType = getDefaultIdentifierType({
        identifierTypes,
        hashAttributeIdentifierTypeMap,
        hashAttribute,
      });
      if (defaultIdentifierType !== identifierType) {
        setIdentifierType(defaultIdentifierType);
      }
      return;
    }
    if (
      !exposureQueryOptions.some((option) => option.value === exposureQueryId)
    ) {
      const defaultExposureQueryId = exposureQueryOptions[0]?.value ?? "";
      if (defaultExposureQueryId !== exposureQueryId) {
        setExposureQueryId(defaultExposureQueryId);
      }
    }
  }, [
    autoRepair,
    exposureQueryId,
    identifierType,
    exposureQueryOptions,
    identifierTypes,
    hashAttributeIdentifierTypeMap,
    hashAttribute,
    setExposureQueryId,
    setIdentifierType,
    copiedIdentifierType,
  ]);

  return {
    exposureQueryId,
    identifierType,
    identifierTypes,
    groupedIdentifierTypes,
    exposureQueryOptions,
    outOfScope,
    identifierUndeclared,
    unavailable,
    holdoutProjects,
    hasExposureQueries: !!datasource && hasAssignmentQueries(datasource),
    setExposureQueryId: selectExposureQueryId,
    changeIdentifierType,
  };
}

type DriftState = Pick<
  Selection,
  | "outOfScope"
  | "identifierUndeclared"
  | "unavailable"
  | "identifierType"
  | "holdoutProjects"
>;

function getDriftNotice({
  outOfScope,
  identifierUndeclared,
  unavailable,
  identifierType,
  holdoutProjects,
}: DriftState): { status: "warning" | "info"; message: string } | null {
  if (unavailable) {
    return {
      status: "info",
      message:
        "You can't access this assignment query's Projects, or it was deleted. Results still update unless it was deleted. It stays selected unless you choose another.",
    };
  }
  if (identifierUndeclared) {
    return {
      status: "warning",
      message: `This assignment query no longer declares "${identifierType}", so results can't update.`,
    };
  }
  if (outOfScope) {
    return {
      status: "info",
      message: holdoutProjects
        ? "This assignment query isn't available to every Project in this Holdout. Results still update."
        : "This assignment query isn't scoped to this Project. Results still update.",
    };
  }
  return null;
}

// Monospace like code, in the surrounding text color.
export function IdentifierCode({ children }: { children: ReactNode }) {
  return (
    <code style={{ color: "inherit", textTransform: "none" }}>{children}</code>
  );
}

/** Why no identifier type can be chosen. */
export function getNoAssignmentQueriesMessage({
  hasExposureQueries,
  holdoutProjects,
}: Pick<Selection, "hasExposureQueries" | "holdoutProjects">): string {
  if (!hasExposureQueries) {
    return "This Data Source has no assignment queries. Add one in the Data Source settings.";
  }
  if (!holdoutProjects) {
    return "No assignment queries are scoped to this Project. Add one in the Data Source settings.";
  }
  // Only a query with no Project limit, its own or its Data Source's, fits.
  if (!holdoutProjects.length) {
    return "No assignment queries are available to a Holdout that covers all Projects. Add one that isn't limited to specific Projects.";
  }
  return "No assignment queries cover every Project this Holdout includes. Add one in the Data Source settings.";
}

export function AssignmentQueryDriftWarning({
  selection,
  as = "callout",
}: {
  selection: DriftState;
  // Under the assignment query field rather than above the form.
  as?: "callout" | "helperText";
}) {
  const drift = getDriftNotice(selection);
  if (!drift) return null;
  return as === "helperText" ? (
    <HelperText status={drift.status} size="sm" mt="2">
      {drift.message}
    </HelperText>
  ) : (
    <Callout status={drift.status} size="sm" mb="3">
      {drift.message}
    </Callout>
  );
}

export function AssignmentQueryDriftIcon({
  selection,
}: {
  selection: DriftState;
}) {
  const drift = getDriftNotice(selection);
  if (!drift) return null;
  // Focusable, so the message is reachable by keyboard and screen readers.
  return (
    <UiTooltip content={drift.message}>
      <Box
        as="span"
        display="inline-block"
        tabIndex={0}
        aria-label={drift.message}
      >
        {drift.status === "warning" ? (
          <PiWarningFill aria-hidden style={{ color: "var(--amber-11)" }} />
        ) : (
          <PiInfo aria-hidden />
        )}
      </Box>
    </UiTooltip>
  );
}

const IDENTIFIER_TYPE_TIP =
  "The unit this experiment is analyzed on. Should correspond to the attribute used to randomize units for this experiment.";
const ASSIGNMENT_TABLE_TIP =
  "The query that records which units saw which variation.";

export default function AssignmentQueryFields({
  selection,
  initialOption,
  placeholder,
  size,
  disabled,
  notice,
  autoFocus = false,
  progressive = false,
  asRows = false,
}: {
  selection: Selection;
  initialOption?: string;
  placeholder?: string;
  size?: "legacy";
  disabled?: boolean;
  notice?: AssignmentQueryNotice | null;
  /** Focuses the assignment table when it mounts. */
  autoFocus?: boolean;
  /** Holds the assignment table back until an identifier type is chosen. */
  progressive?: boolean;
  /** Each field beside its label, as on the experiment's setup page. */
  asRows?: boolean;
}) {
  const {
    exposureQueryId,
    identifierType,
    identifierTypes,
    groupedIdentifierTypes,
    exposureQueryOptions,
    setExposureQueryId,
    changeIdentifierType,
  } = selection;
  const field = (
    label: string,
    tooltip: string,
    select: ReactNode,
    note?: ReactNode,
  ) =>
    asRows ? (
      <SetupFieldRow label={label} tooltip={tooltip}>
        {select}
        {note}
      </SetupFieldRow>
    ) : (
      select
    );
  return (
    <>
      {asRows ? null : <AssignmentQueryDriftWarning selection={selection} />}
      {notice ? (
        <Callout status={notice.status} mb="3">
          {notice.message}
        </Callout>
      ) : null}
      {field(
        "Identifier type",
        IDENTIFIER_TYPE_TIP,
        <SelectField
          size={size}
          label={
            asRows ? undefined : (
              <>
                Identifier Type <Tooltip body={IDENTIFIER_TYPE_TIP} />
              </>
            )
          }
          labelClassName="font-weight-bold"
          helpText={
            identifierTypes.length === 0
              ? getNoAssignmentQueriesMessage(selection)
              : undefined
          }
          value={identifierType ?? ""}
          onChange={changeIdentifierType}
          initialOption={initialOption}
          placeholder={placeholder}
          // An unavailable query's identifier isn't shown, and may not be saved.
          required={!selection.unavailable}
          disabled={disabled}
          sort={false}
          options={groupedIdentifierTypes}
        />,
      )}
      {progressive && !identifierType
        ? null
        : field(
            "Assignment query",
            ASSIGNMENT_TABLE_TIP,
            <SelectField
              size={size}
              label={
                asRows ? undefined : (
                  <>
                    Experiment Assignment Table{" "}
                    <Tooltip body={ASSIGNMENT_TABLE_TIP} />
                  </>
                )
              }
              labelClassName="font-weight-bold"
              helpText={
                identifierType && exposureQueryOptions.length === 0
                  ? `No assignment queries declare the "${identifierType}" identifier type.`
                  : undefined
              }
              value={exposureQueryId ?? ""}
              onChange={setExposureQueryId}
              autoFocus={autoFocus}
              initialOption={initialOption}
              placeholder={placeholder}
              required
              disabled={disabled}
              sort={false}
              options={exposureQueryOptions}
            />,
            <AssignmentQueryDriftWarning
              selection={selection}
              as="helperText"
            />,
          )}
    </>
  );
}

export const POST_STRATIFICATION_CLUSTER_MESSAGE =
  "Post-stratification isn't supported for cluster experiments.";

export function useClusterSubUnitOptions(
  datasource: DataSourceInterfaceWithParams | null | undefined,
  exposureQuery: ExposureQuery | undefined,
  identifierType: string | undefined,
): string[] {
  return useMemo(
    () =>
      exposureQuery
        ? getClusterSubUnitIdentifierTypes(
            exposureQuery,
            datasource,
            identifierType,
          )
        : [],
    [datasource, exposureQuery, identifierType],
  );
}

export const CLUSTER_OFF_FOR_DATASOURCE_MESSAGE =
  "This Data Source has no assignment queries, so this experiment will no longer be analyzed as a cluster experiment. Make sure that still matches how traffic was randomized.";

// Its subunits can't be listed, so the saved one is kept as is. Names the
// assignment query select as AssignmentQueryFields labels it in that layout.
export function getClusterUnavailableQueryMessage(asRows: boolean): string {
  return `Cluster settings can't change while the assignment query is unavailable. Choose another ${
    asRows ? "assignment query" : "Experiment Assignment Table"
  } to edit them.`;
}

const CLUSTER_MODE_CHANGE_MESSAGE =
  "This experiment has already started. Turning Cluster experiment on or off changes how results are analyzed, so make sure it still matches how traffic was randomized.";

export type ClusterChangeAfterLaunch = "mode" | "subunit" | null;

// A started experiment can still change its cluster settings, but should be
// told which one it changed.
export function getClusterChangeAfterLaunch(
  experiment: Pick<
    ExperimentInterfaceStringDates,
    "status" | "isClusterExperiment" | "clusterSubUnitIdentifier"
  >,
  next: { isClusterExperiment: boolean; clusterSubUnitIdentifier: string },
): ClusterChangeAfterLaunch {
  if (experiment.status === "draft") return null;
  if (next.isClusterExperiment !== !!experiment.isClusterExperiment) {
    return "mode";
  }
  return next.isClusterExperiment &&
    next.clusterSubUnitIdentifier !==
      (experiment.clusterSubUnitIdentifier ?? "")
    ? "subunit"
    : null;
}

export function ClusterExperimentFields({
  datasource,
  exposureQuery,
  identifierType,
  isClusterExperiment,
  subUnitIdentifier,
  setIsClusterExperiment,
  setSubUnitIdentifier,
  disabled,
  disabledReason,
  changedAfterLaunch,
  asRows = false,
}: {
  datasource: DataSourceInterfaceWithParams | null | undefined;
  exposureQuery: ExposureQuery | undefined;
  identifierType: string | undefined;
  isClusterExperiment: boolean;
  subUnitIdentifier: string;
  setIsClusterExperiment: (value: boolean) => void;
  setSubUnitIdentifier: (value: string) => void;
  disabled?: boolean;
  /** Why the fields are disabled, shown in place of the subunit's help text. */
  disabledReason?: string;
  changedAfterLaunch?: ClusterChangeAfterLaunch;
  // Each field beside its label, as on the experiment's setup page.
  asRows?: boolean;
}) {
  const { hasCommercialFeature } = useUser();
  const subUnitOptions = useClusterSubUnitOptions(
    datasource,
    exposureQuery,
    identifierType,
  );
  // A new query or identifier can leave the chosen subunit off the list.
  useEffect(() => {
    if (!isClusterExperiment || disabled) return;
    if (subUnitOptions.includes(subUnitIdentifier)) return;
    const next = subUnitOptions[0] ?? "";
    // The form's setter re-renders even when the value is unchanged.
    if (next !== subUnitIdentifier) setSubUnitIdentifier(next);
  }, [
    isClusterExperiment,
    disabled,
    subUnitOptions,
    subUnitIdentifier,
    setSubUnitIdentifier,
  ]);
  // Kept visible on a cluster experiment so it can still be turned off after
  // its query stops declaring a second identifier.
  if (!subUnitOptions.length && !isClusterExperiment) return null;

  const explanation = (
    <>
      Every unit in a <IdentifierCode>{identifierType}</IdentifierCode> gets the
      same variation, and metrics are analyzed on a smaller unit inside it.
    </>
  );
  const premiumLabel = (label: ReactNode) => (
    <PremiumTooltip commercialFeature="cluster-experiments">
      {label}
    </PremiumTooltip>
  );
  const checkbox = (
    <Checkbox
      label={
        asRows
          ? // PremiumTooltip lays its children out in a row, so the sentence
            // goes in as one piece to wrap as text.
            premiumLabel(<span>{explanation}</span>)
          : premiumLabel("Cluster experiment")
      }
      weight={asRows ? "regular" : undefined}
      description={asRows ? undefined : explanation}
      value={isClusterExperiment}
      setValue={setIsClusterExperiment}
      disabled={
        disabled ||
        (!isClusterExperiment && !hasCommercialFeature("cluster-experiments"))
      }
    />
  );
  const launchWarning = (kind: ClusterChangeAfterLaunch, message: ReactNode) =>
    changedAfterLaunch === kind ? (
      <HelperText status="warning" size="sm" mt="2">
        {message}
      </HelperText>
    ) : null;
  const modeWarning = launchWarning("mode", CLUSTER_MODE_CHANGE_MESSAGE);
  const subUnitWarning = launchWarning(
    "subunit",
    <>
      This experiment has already started. Changing the subunit identifier type
      changes which unit its metrics are analyzed on, so check that they can be
      analyzed per <IdentifierCode>{subUnitIdentifier}</IdentifierCode>.
    </>,
  );
  const disabledNote =
    disabled && disabledReason ? (
      <HelperText status="info" size="sm" mt="2">
        {disabledReason}
      </HelperText>
    ) : null;
  const subUnitSelect = (
    <SelectField
      label={asRows ? undefined : "Subunit identifier type"}
      labelClassName={asRows ? undefined : "font-weight-bold"}
      value={subUnitIdentifier}
      onChange={setSubUnitIdentifier}
      placeholder="Choose..."
      // A disabled select can't be changed; its saved value is kept as is.
      required={!disabled}
      disabled={disabled}
      sort={false}
      options={subUnitOptions.map((type) => ({
        label: type,
        value: type,
      }))}
      helpText={
        disabledNote ? undefined : subUnitOptions.length ? (
          <>
            Metrics are analyzed per{" "}
            <IdentifierCode>{subUnitIdentifier}</IdentifierCode> wherever they
            can be.
          </>
        ) : datasource && isManagedWarehouse(datasource) ? (
          "This Data Source has no other identifier type to analyze on."
        ) : exposureQuery ? (
          `${exposureQuery.name} doesn't declare another identifier type to analyze on.`
        ) : (
          "Choose an assignment query to pick a subunit."
        )
      }
    />
  );

  if (asRows) {
    return (
      <>
        <SetupFieldRow label="Cluster experiment" content="text">
          {checkbox}
          {modeWarning}
        </SetupFieldRow>
        {isClusterExperiment && (
          <SetupFieldRow label="Subunit identifier type">
            {subUnitSelect}
            {disabledNote}
            {subUnitWarning}
          </SetupFieldRow>
        )}
      </>
    );
  }
  return (
    <Box mb="4">
      {checkbox}
      {modeWarning}
      {isClusterExperiment && (
        <Box ml="5" mt="3">
          {subUnitSelect}
          {disabledNote}
          {subUnitWarning}
        </Box>
      )}
    </Box>
  );
}
