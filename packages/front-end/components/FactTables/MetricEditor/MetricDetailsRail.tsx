import { Fragment, useState } from "react";
import {
  FactMetricInterface,
  UpdateFactMetricProps,
} from "shared/types/fact-table";
import { PanelSection } from "@/components/DetailsPanel";
import {
  EmptyValue,
  HiddenProject,
  OwnerField,
  PanelEditButton,
  PanelText,
  TagsField,
} from "@/components/DetailsPanelFields";
import EditTagsForm from "@/components/Tags/EditTagsForm";
import EditProjectsForm from "@/components/Projects/EditProjectsForm";
import EditOwnerModal from "@/components/Owner/EditOwnerModal";
import { ReplacedMetricLinks } from "@/components/Metrics/MetricReplacement";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Metadata from "@/ui/Metadata";
import Link from "@/ui/Link";
import { TYPE_LABELS } from "./MetricTypeSelect";
import { formTypeFromStored } from "./metricFormTranslation";

type RailField = "tags" | "projects" | "owner";

// A saved metric's details under the rail's preview. Each row edits on its
// own, in a modal that saves at once.
export default function MetricDetailsRail({
  metric,
  canEdit,
  blockedReason,
}: {
  metric: FactMetricInterface;
  // Shows the pencils, which `blockedReason` disables.
  canEdit: boolean;
  blockedReason: string | null;
}) {
  const { apiCall } = useAuth();
  const { projects, getProjectById, getDatasourceById, mutateDefinitions } =
    useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [editing, setEditing] = useState<RailField | null>(null);
  const close = () => setEditing(null);
  // As the definition reads it; one it can't show has no type to name.
  const type = formTypeFromStored(metric);
  const save = async (changes: UpdateFactMetricProps) => {
    await apiCall(`/fact-metrics/${metric.id}`, {
      method: "PUT",
      body: JSON.stringify(changes),
    });
  };
  const pencil = (label: string, field: RailField) =>
    canEdit ? (
      <PanelEditButton
        label={label}
        onClick={() => setEditing(field)}
        blockedReason={blockedReason}
      />
    ) : null;

  return (
    <>
      <PanelSection title="Details">
        <TagsField
          tags={metric.tags}
          type="metrics"
          action={pencil("Edit tags", "tags")}
        />
        {projects.length > 0 && (
          <Metadata
            size="sm"
            stacked
            label="Projects"
            action={pencil("Edit projects", "projects")}
            value={
              metric.projects?.length ? (
                <PanelText>
                  {metric.projects.map((id, i) => (
                    <Fragment key={id}>
                      {i > 0 && ", "}
                      {getProjectById(id)?.name ?? <HiddenProject id={id} />}
                    </Fragment>
                  ))}
                </PanelText>
              ) : (
                <EmptyValue label="All Projects" />
              )
            }
          />
        )}
        <OwnerField
          owner={metric.owner}
          action={pencil("Edit owner", "owner")}
        />
        {type.representable ? (
          <Metadata
            size="sm"
            stacked
            label="Type"
            value={<PanelText>{TYPE_LABELS[type.type]}</PanelText>}
          />
        ) : null}
        <Metadata
          size="sm"
          stacked
          label="Data source"
          value={
            <PanelText>
              <Link href={`/datasources/${metric.datasource}`}>
                {getDatasourceById(metric.datasource)?.name || "Unknown"}
              </Link>
            </PanelText>
          }
        />
        {metric.replaces?.length ? (
          <Metadata
            size="sm"
            stacked
            label="Replaces"
            value={
              <PanelText>
                <ReplacedMetricLinks replaces={metric.replaces} />
              </PanelText>
            }
          />
        ) : null}
      </PanelSection>
      {editing === "tags" && (
        <EditTagsForm
          tags={metric.tags || []}
          save={(tags) => save({ tags })}
          cancel={close}
          mutate={mutateDefinitions}
          source="fact-metric-page"
        />
      )}
      {editing === "projects" && (
        <EditProjectsForm
          label={<>Projects</>}
          entityName="Metric"
          value={metric.projects || []}
          permissionRequired={(project) =>
            permissionsUtil.canUpdateFactMetric({ projects: [project] }, {})
          }
          save={(projects) => save({ projects })}
          cancel={close}
          mutate={mutateDefinitions}
        />
      )}
      {editing === "owner" && (
        <EditOwnerModal
          owner={metric.owner}
          save={(owner) => save({ owner })}
          cancel={close}
          mutate={mutateDefinitions}
        />
      )}
    </>
  );
}
