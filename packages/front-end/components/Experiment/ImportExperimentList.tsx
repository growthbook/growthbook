import React, { FC, useCallback, useMemo, useState } from "react";
import {
  PastExperiment,
  PastExperimentsInterface,
} from "shared/types/past-experiments";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { formatObservedSplit, observedSplitDiffers } from "shared/experiments";
import { PiWarningFill } from "react-icons/pi";
import { Box } from "@radix-ui/themes";
import { getValidDate, ago, date, datetime, daysBetween } from "shared/dates";
import {
  getExposureQueryIdentifierTypes,
  getPastExperimentQueryName,
  isProjectListValidForProject,
  parseIntWithDefault,
  parseOptionalInt,
} from "shared/util";
import Link from "@/ui/Link";
import { useAddComputedFields, useSearch } from "@/services/search";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import {
  getExposureQueriesInScope,
  getExposureQuery,
  getImportIdentifierTypes,
} from "@/services/datasources";
import useOrgSettings from "@/hooks/useOrgSettings";
import { isCloud } from "@/services/env";
import RunQueriesButton, {
  getQueryStatus,
} from "@/components/Queries/RunQueriesButton";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import Switch from "@/ui/Switch";
import LoadingOverlay from "@/components/LoadingOverlay";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import Tooltip from "@/components/Tooltip/Tooltip";
import { generateVariationId } from "@/services/features";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import UITooltip from "@/ui/Tooltip";

const numberFormatter = new Intl.NumberFormat();

function QueryNames({ queries }: { queries: { id: string; name: string }[] }) {
  return (
    <>
      {queries.map((q, i) => (
        <React.Fragment key={q.id}>
          {i > 0 && (i === queries.length - 1 ? " and " : ", ")}
          <strong>{q.name}</strong>
        </React.Fragment>
      ))}
    </>
  );
}

const ImportExperimentList: FC<{
  onImport: (obj: Partial<ExperimentInterfaceStringDates>) => void;
  importId: string;
  showQueries?: boolean;
  changeDatasource?: (id: string) => void;
}> = ({ onImport, importId, showQueries = true, changeDatasource }) => {
  const { getDatasourceById, ready, datasources, project } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { apiCall } = useAuth();
  const { data, error, mutate } = useApi<{
    experiments: PastExperimentsInterface;
    // Null: imported into a Project the user can't read
    existing: Record<string, string | null>;
    lookbackDays: number;
  }>(`/experiments/import/${importId}`);
  const datasource = data?.experiments?.datasource
    ? getDatasourceById(data?.experiments?.datasource)
    : null;

  const { status } = getQueryStatus(
    data?.experiments?.queries || [],
    data?.experiments?.error,
  );
  const pastExpArr = useAddComputedFields(
    data?.experiments?.experiments,
    (item) => ({
      exposureQueryName: item.exposureQueryId
        ? getExposureQuery(datasource?.settings, item.exposureQueryId)?.name
        : "experiments",
      id: item.trackingKey,
    }),
    [datasource],
  );
  const { pastExperimentsMinLength, defaultDataSource } = useOrgSettings();

  const [minUsersFilter, setMinUsersFilter] = useLocalStorage(
    "pastImportNumUsersFilter",
    "100",
  );
  const [minLengthFilter, setMinLengthFilter] = useLocalStorage(
    "pastImportMinLengthFilter",
    `${pastExperimentsMinLength || 2}`,
  );
  const [alreadyImportedFilter, setAlreadyImportedFilter] = useState(true);
  const [dedupeFilter, setDedupeFilter] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"" | "running" | "stopped">(
    "",
  );

  const [minVariationsFilter, setMinVariationsFilter] = useState("2");
  const [runError, setRunError] = useState<string | null>(null);

  const inScopeQueries = useMemo(
    () => (datasource ? getExposureQueriesInScope(datasource, project) : []),
    [datasource, project],
  );
  // Rows counted on an identifier their query no longer declares would import
  // with a different identifier than their counts, so they're left out.
  const inScopeIdentifierTypes = useMemo(
    () =>
      new Map(
        inScopeQueries.map((q) => [q.id, getExposureQueryIdentifierTypes(q)]),
      ),
    [inScopeQueries],
  );
  const { identifierTypes, initialIdentifierType } = useMemo(
    () => getImportIdentifierTypes(inScopeQueries),
    [inScopeQueries],
  );
  const isRowInScope = useCallback(
    (e: Pick<PastExperiment, "exposureQueryId" | "identifierType">) =>
      !!inScopeIdentifierTypes
        .get(e.exposureQueryId)
        ?.includes(e.identifierType ?? ""),
    [inScopeIdentifierTypes],
  );
  const identifiersWithRows = useMemo(
    () =>
      new Set(
        (data?.experiments?.experiments ?? [])
          .filter(isRowInScope)
          .map((e) => e.identifierType),
      ),
    [data?.experiments?.experiments, isRowInScope],
  );
  const [selectedIdentifierType, setSelectedIdentifierType] = useState<
    string | null
  >(null);
  // Don't open on an identifier with nothing found when another has results
  const startingIdentifierType =
    initialIdentifierType === null ||
    identifiersWithRows.has(initialIdentifierType)
      ? initialIdentifierType
      : (identifierTypes.find((t) => identifiersWithRows.has(t)) ??
        initialIdentifierType);
  const identifierType =
    selectedIdentifierType !== null &&
    identifierTypes.includes(selectedIdentifierType)
      ? selectedIdentifierType
      : startingIdentifierType;
  const isRowAvailable = useCallback(
    (e: Pick<PastExperiment, "exposureQueryId" | "identifierType">) =>
      isRowInScope(e) &&
      (identifierType === null || e.identifierType === identifierType),
    [isRowInScope, identifierType],
  );

  // Searching
  const filterResults = useCallback(
    (items: typeof pastExpArr) => {
      const rows = items.filter((e) => {
        if (!isRowAvailable(e)) return false;
        if (
          minUsersFilter &&
          e.users < parseIntWithDefault(minUsersFilter, 0)
        ) {
          return false;
        }
        if (alreadyImportedFilter) {
          const key = dedupeFilter
            ? e.trackingKey
            : e.trackingKey + "::" + e.exposureQueryId;
          if (data?.existing?.[key] !== undefined) {
            return false;
          }
        }
        const status =
          daysBetween(e.endDate, new Date()) < 2 ? "running" : "stopped";
        if (statusFilter && statusFilter !== status) {
          return false;
        }

        if (
          minLengthFilter &&
          daysBetween(e.startDate, e.endDate) <
            parseIntWithDefault(minLengthFilter, 0)
        ) {
          return false;
        }

        const minVariations = parseOptionalInt(minVariationsFilter);
        if (minVariations !== undefined && e.numVariations < minVariations) {
          return false;
        }

        // Passed all the filters, include it in the table
        return true;
      });

      // Group by trackingKey instead of trackingKey/exposureQueryId
      if (dedupeFilter) {
        const deduped = new Map<string, (typeof rows)[0]>();
        rows.forEach((e) => {
          const key = e.trackingKey;
          if (!deduped.has(key)) {
            deduped.set(key, e);
          } else if ((deduped.get(key)?.users || 0) < e.users) {
            deduped.set(key, e);
          }
        });
        return Array.from(deduped.values());
      }

      return rows;
    },
    [
      alreadyImportedFilter,
      dedupeFilter,
      data?.existing,
      isRowAvailable,
      minLengthFilter,
      minUsersFilter,
      minVariationsFilter,
      statusFilter,
    ],
  );
  const {
    items,
    searchInputProps,
    clear: clearSearch,
    SortableTH,
  } = useSearch({
    items: pastExpArr,
    searchFields: ["trackingKey", "experimentName", "exposureQueryName"],
    defaultSortField: "startDate",
    defaultSortDir: -1,
    localStorageKey: "past-experiments",
    filterResults,
  });

  if (!importId) {
    return <LoadingOverlay />;
  }
  if (error) {
    return <Callout status="error">{error?.message}</Callout>;
  }
  if (!data || !ready) {
    return <LoadingOverlay />;
  }

  const supportedDatasources = datasources
    .filter((d) => d?.properties?.pastExperiments)
    .filter(
      (d) =>
        d.id === data?.experiments?.datasource ||
        isProjectListValidForProject(d.projects, project),
    );

  function clearFilters() {
    setAlreadyImportedFilter(false);
    setMinUsersFilter("0");
    setMinLengthFilter("0");
    setMinVariationsFilter("0");
    setStatusFilter("");
    clearSearch();
  }

  const hasStarted = data.experiments.queries.length > 0;
  // A query the user can't read keeps only its status, with no id to view.
  const viewableQueryIds = data.experiments.queries.flatMap((q) =>
    q.query ? [q.query] : [],
  );
  const someQueriesHidden =
    viewableQueryIds.length < data.experiments.queries.length;
  // Unlike getQueryStatus, an import refresh only fails when every query does.
  const importFailed =
    hasStarted &&
    status !== "running" &&
    (!!data.experiments.error ||
      data.experiments.queries.every((q) => q.status === "failed"));

  const identifierRows = pastExpArr.filter(isRowAvailable);

  // Queries the last refresh didn't run (no permission) or that failed. Records
  // not yet refreshed one query at a time have no runs and can't tell.
  const lastRunQueries = data.experiments.queries;
  const staleQueries =
    status === "running" ||
    !data.experiments.exposureQueryRuns?.length ||
    !lastRunQueries.length
      ? []
      : inScopeQueries.filter(
          (q) =>
            !lastRunQueries.some(
              (r) =>
                r.name === getPastExperimentQueryName(q.id) &&
                r.status === "succeeded",
            ),
        );
  const failedQueries = staleQueries.filter((q) =>
    lastRunQueries.some(
      (r) =>
        r.name === getPastExperimentQueryName(q.id) && r.status === "failed",
    ),
  );
  const skippedQueries = staleQueries.filter((q) => !failedQueries.includes(q));
  const describeStaleResults = (queries: { id: string }[]) => {
    if (queries.length > 1) return "their results may be out of date";
    const lastRunAt = data.experiments.exposureQueryRuns?.find(
      (r) => r.exposureQueryId === queries[0].id,
    )?.lastRunAt;
    return lastRunAt
      ? `its results are from ${date(lastRunAt)}`
      : "its results may be out of date";
  };
  // The earliest data any row on screen can come from
  const lookbackStart = inScopeQueries
    .filter(
      (q) =>
        identifierType === null ||
        inScopeIdentifierTypes.get(q.id)?.includes(identifierType),
    )
    .reduce<Date | null>((earliest, q) => {
      const start = data.experiments.exposureQueryRuns?.find(
        (r) => r.exposureQueryId === q.id,
      )?.start;
      if (!start) return earliest;
      const d = getValidDate(start);
      return !earliest || d < earliest ? d : earliest;
    }, null);

  const staleQueriesUserCantRun = datasource
    ? skippedQueries.filter(
        (q) => !permissionsUtil.canRunPastExperimentQuery(q, datasource),
      )
    : [];

  const totalRows = dedupeFilter
    ? new Set(identifierRows.map((e) => e.trackingKey)).size
    : identifierRows.length;

  return (
    <>
      <div className="row align-items-center mb-4">
        <div className="col-auto">
          {changeDatasource && supportedDatasources.length > 1 ? (
            <SelectField
              size="legacy"
              value={data.experiments.datasource}
              options={supportedDatasources.map((d) => {
                const isDefaultDataSource = d.id === defaultDataSource;
                return {
                  value: d.id,
                  label: `${d.name}${
                    d.description ? ` — ${d.description}` : ""
                  } ${isDefaultDataSource ? " (default)" : ""}`,
                };
              })}
              className="portal-overflow-ellipsis"
              onChange={changeDatasource}
            />
          ) : (
            <>
              <div>
                <strong>{datasource?.name}</strong>
              </div>
              <div className="text-gray font-weight-normal small text-ellipsis">
                {datasource?.description}
              </div>
            </>
          )}
        </div>
        {hasStarted && (
          <div className="col-auto ml-auto">
            <div
              className="text-muted"
              style={{ fontSize: "0.8em" }}
              title={datetime(data.experiments.runStarted ?? "")}
            >
              last updated {ago(data.experiments.runStarted ?? "")}
            </div>
          </div>
        )}
        {datasource &&
          permissionsUtil.canRunPastExperimentQueries(datasource) && (
            <div className="col-auto">
              <RunQueriesButton
                cta={data.experiments.latestData ? "Get New Data" : "Run Query"}
                cancelEndpoint={`/experiments/import/${data.experiments.id}/cancel`}
                mutate={mutate}
                model={data.experiments}
                icon="refresh"
                setError={setRunError}
                onSubmit={async () => {
                  await apiCall<{ id: string }>("/experiments/import", {
                    method: "POST",
                    body: JSON.stringify({
                      datasource: data.experiments.datasource,
                      force: true,
                    }),
                  });
                  await mutate();
                }}
              />
            </div>
          )}
      </div>
      {(runError || importFailed) && (
        <Callout status="error" my="3">
          {runError && <p>Could not start a new import: {runError}</p>}
          {importFailed && (
            <>
              <p>Error importing experiments.</p>
              {datasource?.id && (
                <>
                  {!!datasource?.dateUpdated &&
                  datasource?.dateUpdated > data?.experiments?.dateUpdated ? (
                    <p>
                      Your datasource&apos;s{" "}
                      <em>Experiment Assignment Queries</em> may have been
                      misconfigured. The datasource has been modified since the
                      last data refresh, so use the &apos;Get New Data&apos;
                      button above to check if the issue has been resolved.
                      Otherwise,{" "}
                      <Link href={`/datasources/${datasource.id}?openAll=1`}>
                        edit the datasource
                      </Link>
                      .
                    </p>
                  ) : (
                    <p>
                      Your datasource&apos;s{" "}
                      <em>Experiment Assignment Queries</em> may be
                      misconfigured.{" "}
                      <Link href={`/datasources/${datasource.id}?openAll=1`}>
                        Edit the datasource
                      </Link>
                      .
                    </p>
                  )}
                </>
              )}

              {viewableQueryIds.length > 0 ? (
                <span>
                  <ViewAsyncQueriesButton
                    queries={viewableQueryIds}
                    error={data.experiments.error}
                    ctaComponent={(onClick) => (
                      <Link onClick={onClick}>View queries</Link>
                    )}
                  />{" "}
                  for more information.
                  {someQueriesHidden &&
                    " The list leaves out queries you can't access."}
                </span>
              ) : (
                <span>
                  You can&apos;t access these queries, so their details are
                  hidden. Ask an admin to check them.
                </span>
              )}
            </>
          )}
        </Callout>
      )}
      {staleQueries.length > 0 && (
        <Callout status="warning" my="3">
          {failedQueries.length > 0 && (
            <>
              <QueryNames queries={failedQueries} /> failed on the last refresh,
              so {describeStaleResults(failedQueries)}.{" "}
            </>
          )}
          {skippedQueries.length > 0 && (
            <>
              <QueryNames queries={skippedQueries} />{" "}
              {skippedQueries.length === 1 ? "wasn't" : "weren't"} included in
              the last refresh, so {describeStaleResults(skippedQueries)}.{" "}
            </>
          )}
          {staleQueriesUserCantRun.length > 0 && (
            <>
              Refreshing <QueryNames queries={staleQueriesUserCantRun} />{" "}
              requires permission to run queries in{" "}
              {staleQueriesUserCantRun.length === 1 ? "its" : "their"} Projects.
            </>
          )}
        </Callout>
      )}
      {identifiersWithRows.size === 0 && (
        <div>
          {status === "running" ? (
            <LoadingSpinner />
          ) : !hasStarted ? (
            <>
              <p>
                Click the button above to query the past{" "}
                <strong>{data.lookbackDays} days</strong> of data across all of
                your Experiment Assignment queries.{" "}
                {!isCloud() && (
                  <>
                    You can adjust this lookback window with the{" "}
                    <code>IMPORT_LIMIT_DAYS</code> environment variable.
                  </>
                )}
              </p>
              <p>
                After this initial import, you will be able to perform smaller
                incremental queries to keep this list up-to-date.
              </p>
            </>
          ) : (
            <>
              <h4>No experiments found</h4>
              <p>
                No past experiments were returned from this data source. If you
                are expecting past experiments, check the following:
              </p>
              <ul>
                <li>
                  Too old: this query only shows experiments from the last 12
                  months by default (you can adjust the import date limit from
                  the settings)
                </li>
                <li>
                  Not enough traffic: experiments are not shown if they had
                  fewer than 5 units per variation
                </li>
                <li>
                  Incorrect query: the experiment exposure query runs but is not
                  pulling the right data
                </li>
              </ul>
            </>
          )}
        </div>
      )}
      {identifiersWithRows.size > 0 && (
        <div>
          <h4>Experiments</h4>
          <p>
            These are all of the experiments we found in your datasource{" "}
            {data.experiments.config && (
              <>
                from{" "}
                <strong>
                  {date(lookbackStart ?? data.experiments.config.start)}
                </strong>{" "}
                to <strong>{date(data.experiments.config.end)}</strong>{" "}
                {!isCloud() && (
                  <Tooltip
                    body={
                      <>
                        You can change the lookback window with the{" "}
                        <code>IMPORT_LIMIT_DAYS</code> environment variable.
                      </>
                    }
                  />
                )}
              </>
            )}
            .
          </p>
          <div className="row mb-3 text-align-center bg-light border-top border-bottom">
            {identifierType !== null && identifierTypes.length > 1 && (
              <div className="col-auto">
                <SelectField
                  label="Identifier"
                  labelClassName="small mb-0"
                  value={identifierType}
                  onChange={setSelectedIdentifierType}
                  options={identifierTypes.map((t) => ({ label: t, value: t }))}
                />
              </div>
            )}
            <div className="col-auto">
              <label className="small mb-0">Filter</label>
              <Field
                size="legacy"
                placeholder="Search..."
                type="search"
                {...searchInputProps}
              />
            </div>
            <div className="col-auto">
              <Field
                size="legacy"
                label="# Units"
                labelClassName="small mb-0"
                type="number"
                min={0}
                step={1}
                prepend={<>&ge;</>}
                style={{ width: 80 }}
                value={minUsersFilter}
                onChange={(e) => {
                  setMinUsersFilter(e.target.value || "");
                }}
              />
            </div>
            <div className="col-auto">
              <Field
                size="legacy"
                label="Test Duration"
                labelClassName="small mb-0"
                type="number"
                min={0}
                step={1}
                style={{ width: 60 }}
                value={minLengthFilter}
                onChange={(e) => {
                  setMinLengthFilter(e.target.value || "");
                }}
                prepend={<>&ge;</>}
                append="days"
              />
            </div>
            <div className="col-auto">
              <Field
                size="legacy"
                label="# Variations"
                labelClassName="small mb-0"
                type="number"
                min={1}
                step={1}
                style={{ width: 60 }}
                prepend={<>&ge;</>}
                value={minVariationsFilter}
                onChange={(e) => {
                  setMinVariationsFilter(e.target.value);
                }}
              />
            </div>
            <div className="col-auto">
              <SelectField
                size="legacy"
                label="Status"
                labelClassName="small mb-0"
                options={[
                  { label: "All", value: "" },
                  { label: "Running", value: "running" },
                  { label: "Stopped", value: "stopped" },
                ]}
                value={statusFilter}
                onChange={(value) =>
                  setStatusFilter((value as "" | "stopped" | "running") || "")
                }
              />
            </div>
            <div className="col-auto align-self-center">
              <Switch
                id="hide-imported"
                label="Hide Imported"
                value={alreadyImportedFilter}
                onChange={setAlreadyImportedFilter}
              />
            </div>
            <div className="col-auto align-self-center">
              <Switch
                id="dedupe-experiments"
                label={
                  <>
                    <span>Group by Experiment Id</span>{" "}
                    <Tooltip body="How to handle experiments that appear in multiple Assignment Queries. If toggled ON, collapse them into a single row. If OFF, show each one in a separate row." />
                  </>
                }
                value={dedupeFilter}
                onChange={setDedupeFilter}
              />
            </div>
          </div>
          <small>
            Showing <strong>{items.length}</strong> of{" "}
            <strong>{totalRows}</strong> experiments.{" "}
            {items.length < totalRows && (
              <a
                href="#"
                onClick={(e) => {
                  e.preventDefault();
                  clearFilters();
                }}
              >
                Clear all filters
              </a>
            )}
          </small>
          <table className="table appbox">
            <thead>
              <tr>
                <SortableTH field="exposureQueryName">
                  Assignment Query
                </SortableTH>
                <SortableTH field="experimentName">Experiment Id</SortableTH>
                <SortableTH field="startDate">Date Started</SortableTH>
                <SortableTH field="endDate">Date Ended</SortableTH>
                <SortableTH field="numVariations">Variations</SortableTH>
                <SortableTH field="users">
                  Approx Units{" "}
                  <Tooltip body="This count is approximate and does not de-duplicate units across days; therefore it is likely inflated. Once imported, the unit counts will be accurate." />
                </SortableTH>
                <th>Traffic Split</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => {
                const key = dedupeFilter
                  ? e.trackingKey
                  : e.trackingKey + "::" + e.exposureQueryId;
                const existingId = data?.existing?.[key];

                return (
                  <tr key={key}>
                    <td style={{ wordBreak: "break-word" }}>
                      {e.exposureQueryName}
                    </td>
                    <td style={{ wordBreak: "break-word" }}>
                      {e.experimentName || e.trackingKey}
                    </td>
                    <td>
                      <Tooltip
                        body={
                          e.startOfRange
                            ? "We only have partial data for this experiment since it was already running at the start of our query"
                            : ""
                        }
                      >
                        {date(e.startDate)}
                        {e.startOfRange ? "*" : ""}
                      </Tooltip>
                    </td>
                    <td>{date(e.endDate)}</td>
                    <td>{e.numVariations}</td>
                    <td>{numberFormatter.format(e.users)}</td>
                    <td style={{ maxWidth: 180 }}>
                      {e.weights.map((w) => Math.round(w * 100)).join(" / ")}
                      {existingId === undefined &&
                      observedSplitDiffers(e.weights, e.observedWeights) ? (
                        <UITooltip
                          content={`Approximate observed split is ${formatObservedSplit(
                            e.observedWeights ?? [],
                          )}, which differs from the suggested split. Confirm the planned split before you import.`}
                        >
                          <Box
                            as="span"
                            display="inline-block"
                            ml="1"
                            role="img"
                            tabIndex={0}
                            aria-label="Observed split differs from the suggested split"
                          >
                            <PiWarningFill
                              color="var(--amber-11)"
                              aria-hidden
                            />
                          </Box>
                        </UITooltip>
                      ) : null}
                    </td>
                    <td>
                      {existingId ? (
                        <Link href={`/experiment/${existingId}`}>imported</Link>
                      ) : existingId === null ? (
                        <UITooltip content="Imported into a Project you don't have access to">
                          <span tabIndex={0}>
                            <Text color="text-mid">imported</Text>
                          </span>
                        </UITooltip>
                      ) : (
                        <button
                          className={`btn btn-primary`}
                          onClick={(ev) => {
                            ev.preventDefault();
                            const variations = e.variationKeys.map(
                              (vKey, i) => {
                                let vName = e.variationNames?.[i] || vKey;
                                // If the name is an integer, rename 0 to "Control" and anything else to "Variation {name}"
                                if (vName.match(/^[0-9]{1,2}$/)) {
                                  vName =
                                    vName === "0"
                                      ? "Control"
                                      : `Variation ${vName}`;
                                }
                                return {
                                  id: generateVariationId(),
                                  name: vName,
                                  key: vKey,
                                  screenshots: [],
                                  description: "",
                                };
                              },
                            );
                            const importObj: Partial<ExperimentInterfaceStringDates> =
                              {
                                name: e.experimentName || e.trackingKey,
                                trackingKey: e.trackingKey,
                                datasource: data?.experiments?.datasource,
                                exposureQueryId: e.exposureQueryId || "",
                                exposureQueryIdentifierType: e.identifierType,
                                variations,
                                phases: [
                                  {
                                    coverage: 1,
                                    name: "Main",
                                    reason: "",
                                    variationWeights: e.weights,
                                    variations: variations.map((v) => ({
                                      id: v.id,
                                      status: "active" as const,
                                    })),
                                    dateStarted:
                                      getValidDate(e.startDate)
                                        .toISOString()
                                        .substr(0, 10) + "T00:00:00Z",
                                    dateEnded:
                                      getValidDate(e.endDate)
                                        .toISOString()
                                        .substr(0, 10) + "T23:59:59Z",
                                    condition: "",
                                    namespace: {
                                      enabled: false,
                                      name: "",
                                      range: [0, 1],
                                    },
                                  },
                                ],
                                // Default to stopped if the last data was more than 3 days ago
                                status:
                                  getValidDate(e.endDate).getTime() <
                                  Date.now() - 72 * 60 * 60 * 1000
                                    ? "stopped"
                                    : "running",
                              };
                            onImport(importObj);
                          }}
                        >
                          Import
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {items.length <= 0 && (
                <tr>
                  <td colSpan={8}>
                    <Callout status="info">
                      {identifierType !== null &&
                      !identifiersWithRows.has(identifierType) ? (
                        <em>No experiments found for {identifierType}.</em>
                      ) : (
                        <em>
                          No experiments match your current filters.{" "}
                          <a
                            href="#"
                            onClick={(e) => {
                              e.preventDefault();
                              clearFilters();
                            }}
                          >
                            Clear all filters
                          </a>
                        </em>
                      )}
                    </Callout>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {datasource &&
        permissionsUtil.canRunPastExperimentQueries(datasource) &&
        data.experiments.latestData &&
        status !== "running" && (
          <div className="float-right">
            <Tooltip
              body={
                <>
                  This will wipe the above table and query the past{" "}
                  <strong>{data.lookbackDays} days</strong> of data from
                  scratch. Use the &apos;Get New Data&apos; button above to
                  perform a more efficient incremental query.
                </>
              }
            >
              <a
                href="#"
                className="ml-2 btn btn-link"
                onClick={async (e) => {
                  e.preventDefault();
                  await apiCall<{ id: string }>("/experiments/import", {
                    method: "POST",
                    body: JSON.stringify({
                      datasource: data.experiments.datasource,
                      force: true,
                      refresh: true,
                    }),
                  });
                  await mutate();
                }}
              >
                Full Refresh
              </a>
            </Tooltip>
          </div>
        )}

      {/* With no query the user can access, there's nothing to view. */}
      {showQueries && viewableQueryIds.length > 0 && (
        <div>
          <ViewAsyncQueriesButton
            queries={viewableQueryIds}
            error={data.experiments.error}
            inline={true}
          />
        </div>
      )}
    </>
  );
};

export default ImportExperimentList;
