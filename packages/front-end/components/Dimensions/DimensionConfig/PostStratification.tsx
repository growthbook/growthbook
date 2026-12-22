import { Fragment, ReactNode, useId, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { isEqual, uniqBy } from "lodash";
import { PiDotsSixVertical, PiWarningFill } from "react-icons/pi";
import { PIPELINE_MODE_SUPPORTED_DATA_SOURCE_TYPES } from "shared/enterprise";
import {
  applyDimensionConfigChanges,
  DIMENSION_SETTINGS_BUDGET_VARIATIONS,
  getColumnsWithValues,
  getPrecomputedExposureDimensionKeys,
  getUsablePostStratificationDimensions,
  needsPrecompute,
  getExperimentDimensionColumn,
  getExperimentDimensionKey,
  MAX_PRECOMPUTED_DIMENSION_CELLS,
  PostStratificationList,
} from "shared/experiments";
import { DEFAULT_POST_STRATIFICATION_ENABLED } from "shared/constants";
import { DimensionInterface } from "shared/types/dimension";
import {
  DataSourceInterfaceWithParams,
  DataSourceSettings,
  ExposureQuery,
} from "shared/types/datasource";
import {
  getExposureQueryIdentifierTypes,
  isEventForwarderManaged,
} from "shared/util";
import { useRouter } from "next/router";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { EAQ_ANCHOR_ID } from "@/pages/datasources/[did]";
import DataSourcePicker from "@/components/DataSourcePicker";
import { hasFileConfig } from "@/services/env";
import { datasourceHasWritablePipeline } from "@/services/experiments";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import useOrgSettings from "@/hooks/useOrgSettings";
import useSortableItem from "@/hooks/useSortableItem";
import useUnsavedChangesGuard from "@/hooks/useUnsavedChangesGuard";
import PageHead from "@/components/Layout/PageHead";
import { DetailsPanelLayout, useDetailsPanel } from "@/components/DetailsPanel";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import LoadingOverlay from "@/components/LoadingOverlay";
import FunnelStepDragHandle from "@/components/FactTables/FunnelStepDragHandle";
import { EVENT_FORWARDER_MANAGED_TOOLTIP } from "@/components/Settings/EditDataSource/EventForwarderManaged";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import PremiumCallout from "@/ui/PremiumCallout";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { CellUsageBar, CellUsageText } from "./CellUsage";
import {
  firstValuesTurnOnPrecompute,
  getFirstValuesPermissionReason,
} from "./useValuesRefresh";
import { LAST_DATASOURCE_KEY } from "./useSelectedDatasource";
import {
  addsSeparateQueries,
  getDimensionConfigRows,
  getPostStratificationBudget,
  getPrecomputeCoverage,
} from "./dimensionConfigRows";
import {
  getDimensionDetailPath,
  getPostStratificationPath,
  usePrecomputeAccess,
} from "./DimensionsList";
import {
  getSeparateQueries,
  SeparateQueriesWarning,
} from "./EditPrecomputeModal";
import DimensionNames from "./DimensionNames";
import IdentifierTypeBadges from "./IdentifierTypeBadges";
import styles from "./PostStratification.module.scss";
import PostStratificationValuesModal, {
  getOverLimitText,
} from "./PostStratificationValuesModal";

const MAX_PREVIEW_VARIATIONS = 20;
// Below this, the percentage columns get too narrow for their headers.
const MIN_TABLE_WIDTH = 720;

const MAX_SECTION_IDENTIFIER_TYPES = 4;
const MAX_NOT_AVAILABLE_NAMES = 3;

function clampPreviewVariations(input: string): number {
  const n = parseInt(input);
  if (Number.isNaN(n)) return DIMENSION_SETTINGS_BUDGET_VARIATIONS;
  return Math.min(MAX_PREVIEW_VARIATIONS, Math.max(2, n));
}

export default function PostStratification({
  datasourceId,
}: {
  datasourceId: string;
}) {
  const { getDatasourceById, ready, error } = useDefinitions();
  const datasource = getDatasourceById(datasourceId);
  const breadcrumb = [
    {
      display: "Dimensions",
      href: `/dimensions?datasource=${encodeURIComponent(datasourceId)}`,
    },
    { display: "Post-Stratification" },
  ];

  if (!ready && !error) return <LoadingOverlay />;
  if (error || !datasource) {
    return (
      <Box className="container-fluid pagecontents" p="3">
        <PageHead breadcrumb={breadcrumb} />
        <Callout status={error ? "error" : "warning"}>
          {error
            ? "There was an error loading this Data Source."
            : "This Data Source doesn't exist."}{" "}
          <Link href="/dimensions">Back to Dimensions</Link>
        </Callout>
      </Box>
    );
  }
  return (
    <>
      <PageHead breadcrumb={breadcrumb} />
      <PostStratificationContent key={datasource.id} datasource={datasource} />
    </>
  );
}

function PostStratificationContent({
  datasource,
}: {
  datasource: DataSourceInterfaceWithParams;
}) {
  const { apiCall } = useAuth();
  const { datasources, dimensions, mutateDefinitions } = useDefinitions();
  const router = useRouter();
  const [, setLastDatasource] = useLocalStorage<string>(
    LAST_DATASOURCE_KEY,
    "",
  );
  const datasourceOptions = datasources.filter((d) => d.properties?.dimensions);
  const { hasCommercialFeature } = useUser();
  const orgSettings = useOrgSettings();
  const permissionsUtil = usePermissionsUtil();
  const {
    hasPrecomputeFeature,
    precomputeOffForOrg,
    canEditExposureDimensions,
  } = usePrecomputeAccess(datasource);
  const [draft, setDraft] = useState<Map<string, string[]>>(new Map());
  const [nVariationsInput, setNVariationsInput] = useState(
    String(DIMENSION_SETTINGS_BUDGET_VARIATIONS),
  );
  const nVariations = clampPreviewVariations(nVariationsInput);
  const nVariationsId = useId();
  const [confirming, setConfirming] = useState(false);
  // No panel: the layout is only used for its edge-to-edge save bar
  const details = useDetailsPanel({
    openKey: "post-stratification-panel-open",
    widthKey: "post-stratification-panel-width",
  });

  const settings = datasource.settings;
  const queries = (settings.queries?.exposure ?? []).filter(
    (q) => (q.dimensions ?? []).length > 0,
  );
  const listOf = (q: ExposureQuery) =>
    draft.get(q.id) ?? getUsablePostStratificationDimensions(q);
  const changedQueries = queries.filter(
    (q) => !isEqual(listOf(q), getUsablePostStratificationDimensions(q)),
  );
  const hasChanges = changedQueries.length > 0;
  const discard = () => setDraft(new Map());
  const navigationGuard = useUnsavedChangesGuard(hasChanges, discard);

  const flagged = new Set(getPrecomputedExposureDimensionKeys(settings));
  const turnedOn = [
    ...new Set(
      changedQueries.flatMap((q) =>
        listOf(q).filter((d) => needsPrecompute(q, d, flagged)),
      ),
    ),
  ];
  // Turning pre-compute on would add the dimension to these lists too
  const queriesToSave = queries.filter(
    (q) =>
      changedQueries.includes(q) ||
      turnedOn.some((d) =>
        getColumnsWithValues(q).has(getExperimentDimensionColumn(d)),
      ),
  );
  // Older Data Sources can repeat a query id, and a save takes one list per id
  const postStratification: PostStratificationList[] = uniqBy(
    queriesToSave,
    "id",
  ).map((q) => ({ exposureQueryId: q.id, dimensions: listOf(q) }));
  const dimensionSettings = turnedOn.map((dimension) => ({
    dimension,
    precompute: true,
  }));

  const hasPipeline = datasourceHasWritablePipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  const hasIncrementalRefresh =
    hasPipeline && settings.pipelineSettings?.mode === "incremental";
  const postStratificationOn =
    orgSettings.postStratificationEnabled ??
    DEFAULT_POST_STRATIFICATION_ENABLED;
  const sqlDimensions = useMemo(
    () => dimensions.filter((d) => d.datasource === datasource.id),
    [dimensions, datasource.id],
  );

  const valuesReason = (q: ExposureQuery): string | null => {
    if (hasFileConfig()) return "Data Sources are managed by config.yml.";
    if (isEventForwarderManaged(q)) return EVENT_FORWARDER_MANAGED_TOOLTIP;
    if (!permissionsUtil.canUpdateExposureQuery(q, datasource)) {
      return "You don't have permission to edit this assignment query.";
    }
    return null;
  };
  const sectionReason = (q: ExposureQuery): string | null => {
    const reason = valuesReason(q);
    if (reason) return reason;
    if (
      !settings.exposureDimensionSettingsConfirmed &&
      !permissionsUtil.canUpdateDataSourceSettings(datasource)
    ) {
      return "Saving these settings for the first time needs permission to edit this Data Source's settings.";
    }
    return null;
  };
  const turnOnReason = precomputeOffForOrg
    ? "Pre-computed dimensions are turned off for your organization, so this can't be pre-computed for post-stratification."
    : !canEditExposureDimensions
      ? "Using this dimension turns its pre-compute on, which needs permission to edit this Data Source's settings."
      : null;

  return (
    <DetailsPanelLayout
      details={details}
      panel={null}
      footer={
        hasChanges ? (
          <StagedEditsBar
            changes={
              <Text weight="medium">
                {changedQueries.length === 1
                  ? "1 assignment query changed"
                  : `${changedQueries.length} assignment queries changed`}
              </Text>
            }
            saving={false}
            onDiscard={discard}
            onSave={() => setConfirming(true)}
          />
        ) : null
      }
    >
      <Flex direction="column" gap="6">
        <Flex direction="column" gap="4">
          {navigationGuard.pendingHref ? (
            <ConfirmDialog
              title="Leave without saving?"
              content="You have unsaved post-stratification changes. Leaving this page discards them."
              yesText="Keep editing"
              noText="Leave page"
              onConfirm={navigationGuard.cancelNavigation}
              onCancel={navigationGuard.confirmNavigation}
              onDismiss={navigationGuard.cancelNavigation}
            />
          ) : null}
          {confirming && (
            <SaveConfirmation
              datasource={datasource}
              changedQueries={changedQueries}
              listOf={listOf}
              turnedOn={turnedOn}
              after={
                applyDimensionConfigChanges(
                  settings,
                  dimensionSettings,
                  postStratification,
                ).settings
              }
              hasIncrementalRefresh={hasIncrementalRefresh}
              close={() => setConfirming(false)}
              submit={async () => {
                await apiCall(`/datasource/${datasource.id}/dimension-config`, {
                  method: "PUT",
                  body: JSON.stringify({
                    dimensionSettings,
                    postStratification: postStratification.map((l) => ({
                      source: { type: "exposureQuery", id: l.exposureQueryId },
                      dimensions: l.dimensions,
                    })),
                  }),
                });
                navigationGuard.allowUnload();
                await mutateDefinitions();
                discard();
              }}
            />
          )}

          <Flex direction="column" gap="1">
            <Heading as="h1" size="xl">
              Post-Stratification
            </Heading>
            <Text as="div" color="text-low">
              Pre-computed dimensions that are also used to build the overall
              results.
            </Text>
            {datasourceOptions.length > 1 && (
              // Lines the ghost button's icon up with the title.
              <Box ml="-3">
                <DataSourcePicker
                  value={datasource.id}
                  options={datasourceOptions}
                  onChange={(id) => {
                    setLastDatasource(id);
                    router.push(getPostStratificationPath(id));
                  }}
                  // The unsaved-changes guard asks before leaving.
                  confirmMessage={null}
                />
              </Box>
            )}
          </Flex>

          {!hasCommercialFeature("post-stratification") ? (
            <PremiumCallout
              commercialFeature="post-stratification"
              id="dimensions-post-stratification"
              docSection="dimensions"
            >
              Post-stratify experiment results by pre-computed dimensions to
              reduce variance.
            </PremiumCallout>
          ) : !hasPrecomputeFeature ? (
            <PremiumCallout
              commercialFeature="precomputed-dimensions"
              id="dimensions-post-stratification-precompute"
              docSection="dimensions"
            >
              Post-stratification uses pre-computed dimensions.
            </PremiumCallout>
          ) : precomputeOffForOrg ? (
            <Callout status="info">
              Pre-computed dimensions are turned off for your organization, so
              experiments don&apos;t post-stratify.{" "}
              <Link href="/settings">Change it in General Settings</Link>
            </Callout>
          ) : !postStratificationOn ? (
            <Callout status="info">
              Post-stratification is off by default for your organization, so
              only experiments that turn it on use these settings.{" "}
              <Link href="/settings">Change it in General Settings</Link>
            </Callout>
          ) : null}

          {queries.length > 0 && (
            <Frame px="4" py="3" mb="0">
              <Flex
                align={{ initial: "start", sm: "center" }}
                direction={{ initial: "column", sm: "row" }}
                justify="between"
                gap="4"
              >
                <Flex direction="column" gap="1">
                  <Heading as="h2" size="xs" mb="0">
                    <LabelWithHelp
                      label="Cell Limit"
                      help="A cell is one combination of a variation and a value of each dimension, like Control · US · Chrome. Each dimension also gets one extra value for everything else."
                    />
                  </Heading>
                  <Text color="text-mid">
                    Experiments post-stratify by the dimensions below in order,
                    and leave out any that would go over{" "}
                    {MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()} cells.
                  </Text>
                </Flex>
                <Flex align="center" gap="2" flexShrink="0">
                  <Text
                    as="label"
                    htmlFor={nVariationsId}
                    color="text-mid"
                    mb="0"
                  >
                    Preview for
                  </Text>
                  <Box width="72px">
                    <TextField
                      id={nVariationsId}
                      aria-label="Preview for number of variations"
                      type="number"
                      min={2}
                      max={MAX_PREVIEW_VARIATIONS}
                      value={nVariationsInput}
                      onChange={(e) => setNVariationsInput(e.target.value)}
                      onBlur={() => setNVariationsInput(String(nVariations))}
                    />
                  </Box>
                  <Text color="text-mid">
                    <LabelWithHelp
                      label="variations"
                      help="Experiments with more variations have more cells, so fewer dimensions fit. Change this to see which ones they'd use."
                    />
                  </Text>
                </Flex>
              </Flex>
            </Frame>
          )}
        </Flex>

        {queries.length === 0 ? (
          <Text color="text-low">
            None of {datasource.name}&apos;s assignment queries have dimensions.
            {datasource.type !== "growthbook_clickhouse" &&
              permissionsUtil.canUpdateDataSourceSettings(datasource) && (
                <>
                  {" "}
                  Add columns to one to use them here.{" "}
                  <Link href={`/datasources/${datasource.id}#${EAQ_ANCHOR_ID}`}>
                    Edit assignment queries
                  </Link>
                </>
              )}
          </Text>
        ) : (
          queries.map((q) => (
            <QuerySection
              key={q.id}
              datasource={datasource}
              query={q}
              list={listOf(q)}
              listEdited={draft.has(q.id)}
              setList={(list) =>
                setDraft((current) => new Map(current).set(q.id, list))
              }
              nVariations={nVariations}
              flagged={flagged}
              editReason={sectionReason(q)}
              valuesReason={valuesReason(q)}
              turnOnReason={turnOnReason}
              canTurnOnPrecompute={permissionsUtil.canUpdateDataSourceSettings(
                datasource,
              )}
              sqlDimensions={sqlDimensions}
            />
          ))
        )}
      </Flex>
    </DetailsPanelLayout>
  );
}

function QuerySection({
  datasource,
  query,
  list,
  listEdited,
  setList,
  nVariations,
  flagged,
  editReason,
  valuesReason,
  turnOnReason,
  canTurnOnPrecompute,
  sqlDimensions,
}: {
  datasource: DataSourceInterfaceWithParams;
  query: ExposureQuery;
  list: string[];
  listEdited: boolean;
  setList: (list: string[]) => void;
  nVariations: number;
  flagged: Set<string>;
  editReason: string | null;
  valuesReason: string | null;
  turnOnReason: string | null;
  canTurnOnPrecompute: boolean;
  sqlDimensions: DimensionInterface[];
}) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const [editingValues, setEditingValues] = useState<{
    adding: string | null;
  } | null>(null);
  const { rows, cells } = getPostStratificationBudget(query, list, nVariations);
  const overBudget = rows.filter((r) => !r.fits);
  const withValues = getColumnsWithValues(query);
  const identifierTypes = getExposureQueryIdentifierTypes(query);
  const unused = (query.dimensions ?? []).filter(
    (c) => !list.includes(getExperimentDimensionKey(c)),
  );
  const notAvailable = sqlDimensions.filter((d) =>
    identifierTypes.includes(d.userIdType),
  );
  const hiddenNotAvailable = notAvailable.slice(MAX_NOT_AVAILABLE_NAMES);

  return (
    <Flex direction="column" gap="2" asChild>
      <section className={styles.section}>
        {editingValues && (
          <PostStratificationValuesModal
            datasource={datasource}
            query={query}
            list={list}
            listEdited={listEdited}
            adding={editingValues.adding}
            onListChange={setList}
            nVariations={nVariations}
            close={() => setEditingValues(null)}
          />
        )}
        <Flex direction="column" gap="2">
          <Flex align="center" justify="between" gap="4">
            <Box minWidth="0">
              <Heading as="h2" size="md" mb="0">
                <TruncatedText
                  text={query.name}
                  weight="semibold"
                  maxWidth="min(360px, 100%)"
                />
              </Heading>
            </Box>
            {rows.length > 0 && (
              <Tooltip content={valuesReason} enabled={!!valuesReason}>
                <Flex
                  display="inline-flex"
                  tabIndex={valuesReason ? 0 : undefined}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Edit Values for ${query.name}`}
                    disabled={!!valuesReason}
                    onClick={() => setEditingValues({ adding: null })}
                  >
                    Edit Values
                  </Button>
                </Flex>
              </Tooltip>
            )}
          </Flex>
          <Flex align="center" justify="between" gap="4" wrap="wrap">
            <IdentifierTypeBadges
              types={identifierTypes}
              max={MAX_SECTION_IDENTIFIER_TYPES}
              explain
            />
            {list.length > 0 && (
              <Flex align="center" gap="2">
                {overBudget.length > 0 && (
                  <OverLimitIcon
                    text={getOverLimitText(
                      overBudget.map((r) => r.column).join(", "),
                      nVariations,
                    )}
                  />
                )}
                <Box width="160px" minWidth="0">
                  <CellUsageBar
                    cells={cells}
                    overLimit={overBudget.length > 0}
                    label={`Cells used in ${query.name}`}
                  />
                </Box>
                <Box flexShrink="0" className={styles.cellUsage}>
                  <CellUsageText
                    cells={cells}
                    overLimit={overBudget.length > 0}
                  />
                </Box>
              </Flex>
            )}
          </Flex>
        </Flex>

        <Table
          variant="list"
          stickyHeader={false}
          roundedCorners
          layout="fixed"
          minTableWidth={MIN_TABLE_WIDTH}
          stickyLastColumn
        >
          <TableHeader>
            <TableRow>
              <TableColumnHeader width="76px">Order</TableColumnHeader>
              <TableColumnHeader>Dimension</TableColumnHeader>
              <TableColumnHeader justify="end" width="18%">
                Values
              </TableColumnHeader>
              <TableColumnHeader justify="end" width="22%">
                {/* LabelWithHelp is a flex box, which ignores the cell's text-align */}
                <Flex justify="end">
                  <LabelWithHelp
                    label="Calculation"
                    help="A running total: the total from the row above × this dimension's values, plus one for other values. The first row starts from the number of variations, so moving a row changes it and every row below."
                  />
                </Flex>
              </TableColumnHeader>
              <TableColumnHeader justify="end" width="22%">
                Total cells
              </TableColumnHeader>
              <TableColumnHeader justify="center" width="70px">
                <Flex justify="center">
                  <LabelWithHelp
                    label="Use"
                    help="Also pre-computes this dimension, since post-stratification needs it."
                  />
                </Flex>
              </TableColumnHeader>
            </TableRow>
          </TableHeader>
          <TableBody>
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={({ active, over }) => {
                if (!over || active.id === over.id) return;
                setList(
                  arrayMove(
                    list,
                    list.indexOf(String(active.id)),
                    list.indexOf(String(over.id)),
                  ),
                );
              }}
            >
              <SortableContext
                items={list}
                strategy={verticalListSortingStrategy}
              >
                {rows.map((row, i) => (
                  <SortableRow
                    key={row.dimension}
                    id={row.dimension}
                    label={row.column}
                    reorderable={!editReason}
                  >
                    {(handle) => (
                      <>
                        <TableCell>
                          <Flex align="center" gap="2">
                            {handle}
                            <Text color="text-low">{i + 1}</Text>
                          </Flex>
                        </TableCell>
                        <TableCell>
                          <Link
                            href={getDimensionDetailPath(
                              datasource.id,
                              row.dimension,
                            )}
                          >
                            <TruncatedText
                              text={row.column}
                              maxWidth={280}
                              focusable={false}
                            />
                          </Link>
                        </TableCell>
                        <TableCell justify="end">
                          <Text color="text-low">{row.values}</Text>
                        </TableCell>
                        <TableCell justify="end">
                          <Text color="text-low">
                            {(i === 0
                              ? nVariations
                              : rows[i - 1].cumulativeCells
                            ).toLocaleString()}{" "}
                            × {row.values + 1}
                          </Text>
                        </TableCell>
                        <TableCell justify="end">
                          <Flex
                            align="center"
                            justify="end"
                            gap="1"
                            className={row.fits ? undefined : styles.overLimit}
                          >
                            {!row.fits && (
                              <OverLimitIcon
                                text={getOverLimitText("it", nVariations)}
                              />
                            )}
                            {row.cumulativeCells.toLocaleString()}
                          </Flex>
                        </TableCell>
                        <TableCell justify="center">
                          <Flex justify="center">
                            <Checkbox
                              value
                              setValue={() =>
                                setList(list.filter((d) => d !== row.dimension))
                              }
                              disabled={!!editReason}
                              disabledMessage={editReason ?? undefined}
                              align="center"
                              aria-label={`Use ${row.column} in ${query.name}`}
                            />
                          </Flex>
                        </TableCell>
                      </>
                    )}
                  </SortableRow>
                ))}
              </SortableContext>
            </DndContext>
            {unused.map((column) => {
              const key = getExperimentDimensionKey(column);
              const metadata = query.dimensionMetadata?.find(
                (m) => m.dimension === column,
              );
              const hasValues = withValues.has(column);
              const reason =
                editReason ??
                (!hasValues
                  ? `${column} has no values in ${query.name}. Add values to use it.`
                  : needsPrecompute(query, key, flagged)
                    ? turnOnReason
                    : null);
              const addValuesReason =
                valuesReason ??
                (!canTurnOnPrecompute &&
                firstValuesTurnOnPrecompute(datasource.settings, query, column)
                  ? getFirstValuesPermissionReason(column, query.name)
                  : null);
              return (
                <TableRow key={key}>
                  <TableCell>
                    <Flex align="center" gap="2">
                      <UnavailableDragHandle />
                      <Text color="text-low">—</Text>
                    </Flex>
                  </TableCell>
                  <TableCell>
                    <Link href={getDimensionDetailPath(datasource.id, key)}>
                      <TruncatedText
                        text={column}
                        maxWidth={280}
                        focusable={false}
                      />
                    </Link>
                  </TableCell>
                  <TableCell justify="end">
                    {hasValues ? (
                      <Text color="text-low">
                        {metadata?.specifiedSlices?.length ?? 0}
                      </Text>
                    ) : (
                      <Tooltip
                        content={addValuesReason}
                        enabled={!!addValuesReason}
                      >
                        <Flex
                          display="inline-flex"
                          tabIndex={addValuesReason ? 0 : undefined}
                        >
                          <Link
                            aria-label={`Add values for ${column} in ${query.name}`}
                            disabled={!!addValuesReason}
                            onClick={() => setEditingValues({ adding: key })}
                          >
                            Add values
                          </Link>
                        </Flex>
                      </Tooltip>
                    )}
                  </TableCell>
                  <TableCell justify="end">
                    <Text color="text-low">—</Text>
                  </TableCell>
                  <TableCell justify="end">
                    <Text color="text-low">Not used</Text>
                  </TableCell>
                  <TableCell justify="center">
                    <Flex justify="center">
                      <Checkbox
                        value={false}
                        setValue={() => setList([...list, key])}
                        disabled={!!reason}
                        disabledMessage={reason ?? undefined}
                        align="center"
                        aria-label={`Use ${column} in ${query.name}`}
                      />
                    </Flex>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {notAvailable.length > 0 && (
          <Text color="text-low">
            <LabelWithHelp
              label={
                <span>
                  Not available:{" "}
                  {notAvailable
                    .slice(0, MAX_NOT_AVAILABLE_NAMES)
                    .map((d, i) => (
                      <Fragment key={d.id}>
                        {i > 0 && ", "}
                        <Text weight="medium" color="text-mid">
                          {d.name}
                        </Text>
                      </Fragment>
                    ))}
                  {hiddenNotAvailable.length > 0 && (
                    <>
                      , and{" "}
                      <Tooltip
                        content={hiddenNotAvailable
                          .map((d) => d.name)
                          .join(", ")}
                      >
                        <span tabIndex={0} className={styles.more}>
                          {hiddenNotAvailable.length} more
                        </span>
                      </Tooltip>
                    </>
                  )}
                </span>
              }
              help="Only Exposure Dimensions can be used for post-stratification."
            />
          </Text>
        )}
      </section>
    </Flex>
  );
}

function SortableRow({
  id,
  label,
  reorderable,
  children,
}: {
  id: string;
  label: string;
  reorderable: boolean;
  children: (handle: ReactNode) => ReactNode;
}) {
  const { setNodeRef, style, isDragging, handle } = useSortableItem(id);
  return (
    <TableRow
      ref={setNodeRef}
      style={{ ...style, opacity: isDragging ? 0.4 : 1 }}
    >
      {children(
        reorderable ? (
          <FunnelStepDragHandle handleProps={handle} label={label} />
        ) : (
          <UnavailableDragHandle />
        ),
      )}
    </TableRow>
  );
}

function OverLimitIcon({ text }: { text: string }) {
  return (
    <Tooltip content={text}>
      <Flex tabIndex={0} role="img" aria-label={text} display="inline-flex">
        <PiWarningFill color="var(--amber-11)" />
      </Flex>
    </Tooltip>
  );
}

function UnavailableDragHandle() {
  return (
    <Flex aria-hidden flexShrink="0" className={styles.unavailableHandle}>
      <PiDotsSixVertical size={14} color="var(--gray-a6)" />
    </Flex>
  );
}

function SaveConfirmation({
  datasource,
  changedQueries,
  listOf,
  turnedOn,
  after,
  hasIncrementalRefresh,
  close,
  submit,
}: {
  datasource: DataSourceInterfaceWithParams;
  changedQueries: ExposureQuery[];
  listOf: (q: ExposureQuery) => string[];
  turnedOn: string[];
  after: DataSourceSettings;
  hasIncrementalRefresh: boolean;
  close: () => void;
  submit: () => Promise<void>;
}) {
  const { hasCommercialFeature } = useUser();
  const canUseIncrementalRefresh =
    PIPELINE_MODE_SUPPORTED_DATA_SOURCE_TYPES.incremental.includes(
      datasource.type,
    ) && hasCommercialFeature("pipeline-mode");
  const settings = datasource.settings;
  const queryName = (id: string) =>
    settings.queries?.exposure?.find((q) => q.id === id)?.name ?? id;
  const beforeRows = getDimensionConfigRows({ settings, dimensions: [] });
  const afterRows = getDimensionConfigRows({ settings: after, dimensions: [] });
  const separateQueries =
    hasIncrementalRefresh && addsSeparateQueries(settings, after)
      ? getSeparateQueries({ rows: beforeRows, after, checkedSql: [] })
      : [];
  const noLongerPrecomputed = beforeRows.flatMap((before) => {
    const afterRow = afterRows.find((r) => r.dimension === before.dimension);
    if (!afterRow || !before.precompute) return [];
    const { precomputed } = getPrecomputeCoverage({
      row: before,
      settings,
      hasIncrementalRefresh,
    });
    const { notPostStratified, overBudget } = getPrecomputeCoverage({
      row: afterRow,
      settings: after,
      hasIncrementalRefresh,
    });
    return [
      {
        name: before.name,
        removedFrom: precomputed.filter((id) => notPostStratified.includes(id)),
        overLimitIn: precomputed.filter((id) => overBudget.includes(id)),
      },
    ];
  });
  const noLongerPrecomputedIn = (name: string, queryIds: string[]) => (
    <>
      <Text size="sm" weight="semibold">
        {name}
      </Text>{" "}
      will no longer be pre-computed in {queryIds.map(queryName).join(", ")}
    </>
  );
  const removed = noLongerPrecomputed.filter((d) => d.removedFrom.length > 0);
  const overLimit = noLongerPrecomputed.filter((d) => d.overLimitIn.length > 0);

  return (
    <ModalStandard
      open
      header={`Save changes to ${datasource.name}?`}
      cta="Save changes"
      trackingEventModalType="save-dimension-post-stratification"
      close={close}
      submit={submit}
    >
      <Flex direction="column" gap="4">
        {separateQueries.length > 0 && (
          <SeparateQueriesWarning
            rows={separateQueries}
            savePrecomputesMore={!settings.exposureDimensionSettingsConfirmed}
          />
        )}
        {removed.length > 0 && (
          <Callout status="warning" size="sm">
            {removed.map(({ name, removedFrom }) => (
              <Fragment key={name}>
                {noLongerPrecomputedIn(name, removedFrom)}.{" "}
              </Fragment>
            ))}
            {canUseIncrementalRefresh &&
              `To keep ${removed.length === 1 ? "it" : "them"} pre-computed, turn on incremental refresh.`}
          </Callout>
        )}
        {overLimit.length > 0 && (
          <Callout status="warning" size="sm">
            {overLimit.map(({ name, overLimitIn }, i) => (
              <Fragment key={name}>
                {i > 0 && " "}
                {noLongerPrecomputedIn(name, overLimitIn)} because it&apos;s
                over the {MAX_PRECOMPUTED_DIMENSION_CELLS.toLocaleString()}-cell
                limit.
              </Fragment>
            ))}
          </Callout>
        )}
        <Text as="p" mb="0">
          Running experiments use the new order at their next update.
        </Text>
        {changedQueries.map((q) => {
          const list = listOf(q).map(getExperimentDimensionColumn);
          return (
            <Flex key={q.id} direction="column" gap="1">
              <Text weight="semibold">{q.name}</Text>
              <Text>
                {list.length ? (
                  <>
                    Post-stratify by <DimensionNames names={list} inOrder />
                  </>
                ) : (
                  "No post-stratification"
                )}
              </Text>
            </Flex>
          );
        })}
        {turnedOn.length > 0 && (
          <Text as="p" mb="0">
            Also starts pre-computing{" "}
            <DimensionNames
              names={turnedOn.map(getExperimentDimensionColumn)}
            />
            .
          </Text>
        )}
      </Flex>
    </ModalStandard>
  );
}
