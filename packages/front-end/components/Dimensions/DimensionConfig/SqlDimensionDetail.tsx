import { ComponentProps, useState } from "react";
import { useRouter } from "next/router";
import { Box, Flex } from "@radix-ui/themes";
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
import PageHead from "@/components/Layout/PageHead";
import {
  DetailsPageMenu,
  DetailsPageTitleBar,
} from "@/components/Layout/DetailsPageHeader";
import { DetailsPanelToggle } from "@/components/CollapsiblePanelLayout";
import { PageBleed } from "@/components/Layout/PageFrame";
import { usePageTopOffset } from "@/components/Layout/pageTopOffset";
import DetailsPanel, {
  DetailsPanelLayout,
  PanelSection,
  useDetailsPanel,
} from "@/components/DetailsPanel";
import {
  MarkdownValue,
  OwnerField,
  PanelEditButton,
  PanelText,
  ProjectsField,
} from "@/components/DetailsPanelFields";
import Code from "@/components/SyntaxHighlighting/Code";
import Callout from "@/ui/Callout";
import ConfirmDialog from "@/ui/ConfirmDialog";
import { DropdownMenuItem } from "@/ui/DropdownMenu";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Metadata from "@/ui/Metadata";
import Switch from "@/ui/Switch";
import { getDimensionConfigRows } from "./dimensionConfigRows";
import {
  getManagedDimensionReason,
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
  breadcrumb,
}: {
  datasource: DataSourceInterfaceWithParams;
  dimension: DimensionInterface;
  breadcrumb: ComponentProps<typeof PageHead>["breadcrumb"];
}) {
  const router = useRouter();
  const { apiCall } = useAuth();
  const { mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [editing, setEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const details = useDetailsPanel({
    openKey: "sql-dimension-details-panel-open",
    widthKey: "sql-dimension-details-panel-width",
    tab: "overview",
    homeTab: "overview",
  });

  const stickyTop = usePageTopOffset();

  const managedReason = getManagedDimensionReason(dimension);
  const editReason =
    managedReason ??
    (permissionsUtil.canUpdateDimension(dimension, {})
      ? null
      : "You don't have permission to edit this dimension.");
  const deleteReason =
    managedReason ??
    (permissionsUtil.canDeleteDimension(dimension)
      ? null
      : "You don't have permission to delete this dimension.");
  const timing = getDimensionTiming(dimension);
  const queryLanguage = datasource.properties?.queryLanguage ?? "sql";
  const supportsSQL = queryLanguage === "sql";

  return (
    <>
      <PageHead breadcrumb={breadcrumb} />
      {editing && (
        <DimensionForm
          close={() => setEditing(false)}
          current={dimension}
          noun="SQL Dimension"
        />
      )}

      <DetailsPageTitleBar
        title={dimension.name}
        menu={
          <Flex align="center" gap="2">
            <DetailsPageMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuItem
                disabled={!!editReason}
                tooltip={editReason ?? undefined}
                onClick={() => setEditing(true)}
              >
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!!deleteReason}
                tooltip={deleteReason ?? undefined}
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
            </DetailsPageMenu>
            <DetailsPanelToggle
              open={details.open}
              setOpen={details.toggle}
              className="header-tabs-toggle"
            />
          </Flex>
        }
      />
      <PageBleed style={{ borderBottom: "1px solid var(--gray-a5)" }} />
      <DetailsPanelLayout
        details={details}
        stickyTop={stickyTop}
        panel={
          <DetailsPanel>
            <PanelSection
              title="General"
              action={
                !editReason ? (
                  <PanelEditButton
                    label="Edit SQL Dimension"
                    onClick={() => setEditing(true)}
                  />
                ) : null
              }
            >
              <Metadata
                size="sm"
                stacked
                label="Description"
                value={<MarkdownValue markdown={dimension.description} />}
              />
              <Metadata
                size="sm"
                stacked
                label="Data Source"
                value={
                  <PanelText>
                    <Link href={`/datasources/${datasource.id}`}>
                      {datasource.name}
                    </Link>
                  </PanelText>
                }
              />
              <Metadata
                size="sm"
                stacked
                label="Identifier type"
                value={<PanelText>{dimension.userIdType}</PanelText>}
              />
              {supportsSQL && (
                <Metadata
                  size="sm"
                  stacked
                  label="Query returns"
                  value={
                    <PanelText>
                      {TIMING_OPTIONS.find((o) => o.value === timing)?.label}
                    </PanelText>
                  }
                />
              )}
              {dimension.nullLabel && (
                <Metadata
                  size="sm"
                  stacked
                  label="Missing/NULL value label"
                  value={<PanelText>{dimension.nullLabel}</PanelText>}
                />
              )}
              <OwnerField owner={dimension.owner} />
              <ProjectsField projects={dimension.projects ?? []} />
            </PanelSection>
          </DetailsPanel>
        }
      >
        <div className="details-column">
          <Box className="contents container-fluid pagecontents">
            <Flex direction="column" gap="4">
              <SqlPrecomputeSetting
                datasource={datasource}
                dimension={dimension}
              />
              <Flex direction="column" gap="2">
                <Heading as="h2" size="md" mb="0">
                  {supportsSQL ? "SQL" : "Event Condition"}
                </Heading>
                <Code
                  language={queryLanguage}
                  code={dimension.sql}
                  expandable={true}
                />
              </Flex>
            </Flex>
          </Box>
        </div>
      </DetailsPanelLayout>
    </>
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
        canUpdateDimension: permissionsUtil.canUpdateDimension(
          dimension,
          dimension,
        ),
        hasPipeline,
        hasPipelineFeature: hasCommercialFeature("pipeline-mode"),
        precomputedOnType:
          countPrecomputedSqlDimensions(
            dimensions.filter((d) => d.datasource === datasource.id),
          ).get(dimension.userIdType) ?? 0,
        turnsOnAnotherOfType: false,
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
