import React, { FC, useCallback, useMemo, useState } from "react";
import {
  DataSourceInterfaceWithParams,
  FeatureUsageQuery,
} from "shared/types/datasource";
import cloneDeep from "lodash/cloneDeep";
import omit from "lodash/omit";
import { PiDotsThreeVertical, PiPlus } from "react-icons/pi";
import {
  getActiveFeatureUsageQuery,
  isEventForwarderManaged,
} from "shared/util";
import { Box, Flex, Heading, IconButton } from "@radix-ui/themes";
import {
  EVENT_FORWARDER_MANAGED_TOOLTIP,
  EventForwarderManagedBadge,
} from "@/components/Settings/EditDataSource/EventForwarderManaged";
import { DataSourceQueryEditingModalBaseProps } from "@/components/Settings/EditDataSource/types";
import Code from "@/components/SyntaxHighlighting/Code";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import Switch from "@/ui/Switch";
import HelperText from "@/ui/HelperText";
import AdvancedSection from "@/components/AdvancedSection";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { hasFileConfig } from "@/services/env";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import { Select, SelectItem } from "@/ui/Select";
import { useUser } from "@/services/UserContext";
import { FeatureEvaluationQueryModal } from "./FeatureEvaluationQueryModal";

type FeatureEvaluationQueriesProps = Omit<
  DataSourceQueryEditingModalBaseProps,
  "onCancel"
>;
type UIMode = "view" | "edit" | "add" | "dimension";

// The cache times offered, in minutes; 0 means results aren't saved
const CACHE_MINUTES_OPTIONS = [0, 15, 60, 6 * 60, 24 * 60];

function formatCacheMinutes(minutes: number): string {
  if (minutes === 0) return "Don't save";
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return days === 1 ? "1 day" : `${days} days`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export const FeatureEvaluationQueries: FC<FeatureEvaluationQueriesProps> = ({
  dataSource,
  onSave,
  canEdit = true,
}) => {
  const [uiMode, setUiMode] = useState<UIMode>("view");
  const [validatingQuery, setValidatingQuery] = useState(false);
  const [savingSetting, setSavingSetting] = useState<
    "liveRefresh" | "cacheMinutes" | null
  >(null);
  const [settingError, setSettingError] = useState<{
    setting: "liveRefresh" | "cacheMinutes";
    message: string;
  } | null>(null);
  const { featureDiagnostics } = useUser();

  const permissionsUtil = usePermissionsUtil();
  canEdit = canEdit && permissionsUtil.canUpdateDataSourceSettings(dataSource);

  const featureUsageQuery = useMemo(
    () =>
      getActiveFeatureUsageQuery(dataSource.settings?.queries?.featureUsage),
    [dataSource.settings?.queries?.featureUsage],
  );

  const handleActionDeleteClicked = useCallback(
    () => async () => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      const existing = copy.settings.queries?.featureUsage ?? [];
      const next = existing.filter(
        (query) => query.id !== featureUsageQuery?.id,
      );

      if (!copy.settings.queries) {
        copy.settings.queries = { featureUsage: next };
      } else {
        copy.settings.queries.featureUsage = next;
      }

      await onSave(copy);
    },
    [dataSource, featureUsageQuery?.id, onSave],
  );

  const handleSave = useCallback(
    () => async (savedQuery: FeatureUsageQuery) => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      const existing = copy.settings.queries?.featureUsage ?? [];
      const index = existing.findIndex((query) => query.id === savedQuery.id);

      if (!copy.settings.queries) {
        copy.settings.queries = { featureUsage: [savedQuery] };
      } else if (index >= 0) {
        copy.settings.queries.featureUsage = existing.map((query, idx) =>
          idx === index ? savedQuery : query,
        );
      } else {
        copy.settings.queries.featureUsage = [...existing, savedQuery];
      }

      await onSave(copy);
    },
    [dataSource, onSave],
  );

  // Opens on its own when a setting is changed, so that's visible at a glance
  const [advancedOpen, setAdvancedOpen] = useState(
    !!featureUsageQuery?.liveRefresh ||
      featureUsageQuery?.cacheMinutes !== undefined,
  );

  const saveSetting = useCallback(
    async (
      setting: "liveRefresh" | "cacheMinutes",
      query: FeatureUsageQuery,
    ) => {
      setSettingError(null);
      setSavingSetting(setting);
      try {
        await handleSave()(query);
      } catch (e) {
        setSettingError({
          setting,
          message: e instanceof Error ? e.message : "Couldn't save.",
        });
      } finally {
        setSavingSetting(null);
      }
    },
    [handleSave],
  );

  const handleValidate = useCallback(
    () => async () => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      setValidatingQuery(true);
      await onSave(copy);
      setValidatingQuery(false);
    },
    [dataSource, onSave],
  );

  if (!dataSource) {
    console.error("ImplementationError: dataSource cannot be null");
    return null;
  }

  const isManaged =
    !!featureUsageQuery && isEventForwarderManaged(featureUsageQuery);
  // A saved time below the server minimum shows as the minimum, which is
  // what the server uses
  const savedCacheMinutes =
    featureUsageQuery?.cacheMinutes === undefined
      ? null
      : Math.max(
          featureUsageQuery.cacheMinutes,
          featureDiagnostics?.minCacheMinutes ?? 0,
        );
  const managedTooltip = isManaged
    ? EVENT_FORWARDER_MANAGED_TOOLTIP
    : undefined;

  return (
    <Box>
      <Flex align="center" gap="2" mb="3" justify="between">
        <Box>
          <Flex align="center" gap="3" mb="0">
            <Heading as="h3" size="4" mb="0">
              Feature Usage Query
              {isManaged && (
                <EventForwarderManagedBadge type="feature usage query" />
              )}
            </Heading>
          </Flex>
        </Box>

        {canEdit && (
          <Flex gap="2">
            {!featureUsageQuery && (
              <Button onClick={() => setUiMode("add")} icon={<PiPlus />}>
                Add
              </Button>
            )}
            {featureUsageQuery && (
              <DropdownMenu
                trigger={
                  <IconButton
                    variant="ghost"
                    color="gray"
                    radius="full"
                    size="2"
                    highContrast
                    aria-label="Feature usage query actions"
                  >
                    <PiDotsThreeVertical size={18} />
                  </IconButton>
                }
                menuPlacement="end"
                variant="soft"
              >
                <DropdownMenuItem
                  onClick={() => setUiMode("edit")}
                  disabled={isManaged}
                  tooltip={managedTooltip}
                >
                  Edit Query
                </DropdownMenuItem>

                <DropdownMenuItem
                  color="red"
                  disabled={isManaged}
                  tooltip={managedTooltip}
                  confirmation={{
                    submit: handleActionDeleteClicked(),
                    confirmationTitle: "Delete Feature Usage Query",
                    cta: "Delete",
                    getConfirmationContent: async () =>
                      "Are you sure you want to delete this feature usage query?",
                  }}
                >
                  Delete
                </DropdownMenuItem>
              </DropdownMenu>
            )}
          </Flex>
        )}
      </Flex>
      <p>
        Returns a list of feature evaluation events for feature evaluation
        diagnostics.
      </p>

      {!featureUsageQuery ? (
        <Callout status="info">
          A feature usage query has not been added. Feature usage queries are
          required for feature evaluation diagnostics.
        </Callout>
      ) : null}

      {featureUsageQuery && (
        <Box p="2">
          {featureUsageQuery.description ? (
            <Text as="p" color="text-mid">
              {featureUsageQuery.description}
            </Text>
          ) : null}
          {featureUsageQuery.error ? (
            <Callout status="error" mb="3">
              This query had an error with it the last time it ran:{" "}
              <Box className="font-weight-bold" py="2">
                {featureUsageQuery.error}
              </Box>
              <Box mt="3">
                <Button
                  color="inherit"
                  onClick={handleValidate()}
                  loading={validatingQuery}
                >
                  Check it again.
                </Button>
              </Box>
            </Callout>
          ) : null}
          <Code
            language="sql"
            code={featureUsageQuery.query}
            containerClassName="mb-0"
            expandable
          />
          {featureDiagnostics?.enabled ? (
            <Box mt="3">
              <AdvancedSection open={advancedOpen} setOpen={setAdvancedOpen}>
                <Switch
                  value={!!featureUsageQuery.liveRefresh}
                  disabled={!canEdit || !!savingSetting}
                  onChange={(liveRefresh) =>
                    saveSetting(
                      "liveRefresh",
                      liveRefresh
                        ? { ...featureUsageQuery, liveRefresh }
                        : omit(featureUsageQuery, "liveRefresh"),
                    )
                  }
                  label="Live refresh"
                  description="Adds a past hour graph that refreshes every few seconds. Each refresh queries your warehouse."
                  state={
                    settingError?.setting === "liveRefresh"
                      ? "error"
                      : "default"
                  }
                  stateLabel={
                    settingError?.setting === "liveRefresh"
                      ? settingError.message
                      : undefined
                  }
                />
                <Box mt="3" maxWidth="300px">
                  <Select
                    label="Cache results for"
                    value={
                      savedCacheMinutes === null
                        ? "default"
                        : String(savedCacheMinutes)
                    }
                    setValue={(value) =>
                      saveSetting(
                        "cacheMinutes",
                        value === "default"
                          ? omit(featureUsageQuery, "cacheMinutes")
                          : {
                              ...featureUsageQuery,
                              cacheMinutes: Number(value),
                            },
                      )
                    }
                    disabled={!canEdit || !!savingSetting}
                    error={
                      settingError?.setting === "cacheMinutes"
                        ? settingError.message
                        : undefined
                    }
                  >
                    <SelectItem value="default">
                      Default (
                      {formatCacheMinutes(
                        Math.max(
                          featureDiagnostics.defaultCacheMinutes,
                          featureDiagnostics.minCacheMinutes,
                        ),
                      ).toLowerCase()}
                      )
                    </SelectItem>
                    {[
                      ...new Set([
                        ...CACHE_MINUTES_OPTIONS,
                        // A time set through the API is still shown
                        ...(savedCacheMinutes === null
                          ? []
                          : [savedCacheMinutes]),
                      ]),
                    ]
                      .filter(
                        (minutes) =>
                          minutes >= featureDiagnostics.minCacheMinutes,
                      )
                      .sort((a, b) => a - b)
                      .map((minutes) => (
                        <SelectItem key={minutes} value={String(minutes)}>
                          {formatCacheMinutes(minutes)}
                        </SelectItem>
                      ))}
                  </Select>
                  <HelperText status="info" size="sm" mt="1">
                    How long a Feature Flag&apos;s evaluations are reused before
                    this query runs again. Doesn&apos;t apply to the live past
                    hour.
                  </HelperText>
                </Box>
                {/* An Event Forwarder's query is locked, but these two
                    settings stay editable and survive its rebuilds */}
                {!canEdit ? (
                  <HelperText status="info" size="sm" mt="2">
                    {hasFileConfig()
                      ? "This Data Source is managed in a config.yml file."
                      : "You don't have permission to edit this Data Source."}
                  </HelperText>
                ) : null}
              </AdvancedSection>
            </Box>
          ) : null}
        </Box>
      )}

      {uiMode === "edit" || uiMode === "add" ? (
        <FeatureEvaluationQueryModal
          featureUsageQuery={uiMode === "edit" ? featureUsageQuery : undefined}
          dataSource={dataSource}
          onSave={handleSave()}
          onCancel={() => setUiMode("view")}
        />
      ) : null}
    </Box>
  );
};
