import { useState } from "react";
import { useRouter } from "next/router";
import { Flex } from "@radix-ui/themes";
import {
  countPrecomputedSqlDimensions,
  getDimensionTiming,
} from "shared/experiments";
import { DimensionInterface } from "shared/types/dimension";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { hasFileConfig } from "@/services/env";
import { useUser } from "@/services/UserContext";
import { datasourceHasWritablePipeline } from "@/services/experiments";
import DimensionForm, {
  TIMING_OPTIONS,
} from "@/components/Dimensions/DimensionForm";
import Markdown from "@/components/Markdown/Markdown";
import Code from "@/components/SyntaxHighlighting/Code";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import {
  DropdownMenu,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Metadata from "@/ui/Metadata";
import Switch from "@/ui/Switch";
import { getDimensionConfigRows } from "./dimensionConfigRows";
import {
  getSqlDimensionPrecomputeDisabledReason,
  SeparateQueriesWarning,
} from "./EditPrecomputeModal";
import {
  PrecomputeUnavailableCallout,
  SQL_PRECOMPUTE_PAUSED,
  usePrecomputeAccess,
} from "./DimensionsList";

export default function SqlDimensionDetail({
  datasource,
  dimension,
}: {
  datasource: DataSourceInterfaceWithParams;
  dimension: DimensionInterface;
}) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { mutateDefinitions, projects, getProjectById } = useDefinitions();
  const { getOwnerDisplay } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const [editing, setEditing] = useState(false);

  const canEdit =
    !dimension.managedBy && permissionsUtil.canUpdateDimension(dimension, {});
  const canDelete =
    !dimension.managedBy && permissionsUtil.canDeleteDimension(dimension);
  const timing = getDimensionTiming(dimension);

  return (
    <Flex direction="column" gap="4">
      {editing && (
        <DimensionForm
          close={() => setEditing(false)}
          current={dimension}
          noun="SQL Dimension"
        />
      )}

      <Flex direction="column" gap="3">
        <Flex align="start" justify="between" gap="4">
          <Heading as="h1" size="xl" overflowWrap="anywhere" mb="0">
            {dimension.name}
          </Heading>
          {(canEdit || canDelete) && (
            <DropdownMenu
              trigger={<MoreMenuTrigger label="More options" size="lg" />}
              menuPlacement="end"
            >
              {canEdit && (
                <DropdownMenuItem onClick={() => setEditing(true)}>
                  Edit
                </DropdownMenuItem>
              )}
              {canDelete && (
                <DropdownMenuItem
                  color="red"
                  confirmation={{
                    confirmationTitle: `Delete ${dimension.name}?`,
                    cta: "Delete",
                    ctaColor: "red",
                    submit: async () => {
                      await apiCall(`/dimensions/${dimension.id}`, {
                        method: "DELETE",
                      });
                      await router.push(
                        `/dimensions?datasource=${encodeURIComponent(datasource.id)}`,
                      );
                      await mutateDefinitions();
                    },
                    getConfirmationContent: async () =>
                      "Experiments that use this dimension will no longer be able to break down results by it.",
                  }}
                >
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenu>
          )}
        </Flex>

        {dimension.description && <Markdown>{dimension.description}</Markdown>}

        <Flex gap="4" align="center" wrap="wrap">
          <Metadata
            label="Data Source"
            value={
              <Link href={`/datasources/${datasource.id}`}>
                {datasource.name}
              </Link>
            }
          />
          <Metadata label="Identifier type" value={dimension.userIdType} />
          <Metadata
            label="Query returns"
            value={TIMING_OPTIONS.find((o) => o.value === timing)?.label}
          />
          {dimension.nullLabel && (
            <Metadata
              label="Missing/NULL value label"
              value={dimension.nullLabel}
            />
          )}
          {projects.length > 0 && (
            <Metadata
              label="Projects"
              value={
                dimension.projects?.length
                  ? dimension.projects
                      .map((p) => getProjectById(p)?.name || p)
                      .join(", ")
                  : "All Projects"
              }
            />
          )}
          <Metadata
            label="Owner"
            value={getOwnerDisplay(dimension.owner) || "None"}
          />
        </Flex>
      </Flex>

      <SqlPrecomputeSetting datasource={datasource} dimension={dimension} />

      <Flex direction="column" gap="2">
        <Heading as="h2" size="md" mb="0">
          SQL
        </Heading>
        <Code language="sql" code={dimension.sql} expandable={true} />
      </Flex>
    </Flex>
  );
}

function SqlPrecomputeSetting({
  datasource,
  dimension,
}: {
  datasource: DataSourceInterfaceWithParams;
  dimension: DimensionInterface;
}) {
  const { apiCall } = useAuth();
  const { dimensions, mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const { hasCommercialFeature } = useUser();
  const { hasPrecomputeFeature, precomputeOffForOrg } =
    usePrecomputeAccess(datasource);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (precomputeOffForOrg) {
    return (
      <PrecomputeUnavailableCallout
        hasPrecomputeFeature={hasPrecomputeFeature}
      />
    );
  }

  const precompute = !!dimension.precompute;
  const hasPipeline = datasourceHasWritablePipeline(
    datasource,
    hasCommercialFeature("pipeline-mode"),
  );
  const hasIncrementalRefresh =
    hasPipeline && datasource.settings.pipelineSettings?.mode === "incremental";
  const disabledReason = hasFileConfig()
    ? "Data Sources are managed by config.yml."
    : getSqlDimensionPrecomputeDisabledReason({
        dimension,
        checked: precompute,
        datasource,
        canUpdateDimension: permissionsUtil.canUpdateDimension,
        hasPipeline,
        hasPipelineFeature: hasCommercialFeature("pipeline-mode"),
        precomputedOnType:
          countPrecomputedSqlDimensions(
            dimensions.filter((d) => d.datasource === datasource.id),
          ).get(dimension.userIdType) ?? 0,
        turnsOnAnother: false,
      });
  const rows = getDimensionConfigRows({
    settings: datasource.settings,
    dimensions: [dimension],
  }).filter((r) => r.type === "sql");

  const save = async (on: boolean) => {
    setSaving(true);
    setSaveError(null);
    try {
      await apiCall(`/datasource/${datasource.id}/dimension-config`, {
        method: "PUT",
        body: JSON.stringify({
          dimensionSettings: [{ dimension: dimension.id, precompute: on }],
        }),
      });
      await mutateDefinitions();
    } catch (e) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Frame px="5" py="4" mb="0">
      {confirming && (
        <ConfirmDialog
          title={`Pre-compute ${dimension.name}?`}
          content={
            <SeparateQueriesWarning rows={rows} savePrecomputesMore={false} />
          }
          yesText="Pre-compute"
          onConfirm={async () => {
            setConfirming(false);
            await save(true);
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
      <Flex direction="column" gap="2">
        <Switch
          value={precompute}
          disabled={!!disabledReason || saving}
          disabledMessage={disabledReason ?? undefined}
          onChange={(on) => {
            // On incremental refresh it runs as its own query
            if (on && hasIncrementalRefresh) {
              setConfirming(true);
              return;
            }
            void save(on);
          }}
          label="Pre-compute on every experiment update"
          description={
            precompute && !hasPipeline
              ? SQL_PRECOMPUTE_PAUSED
              : `Applies to experiments analyzed by ${dimension.userIdType}.`
          }
        />
        {saveError && <Callout status="error">{saveError}</Callout>}
      </Flex>
    </Frame>
  );
}
