import { useState } from "react";
import {
  FactMetricInterface,
  UpdateFactMetricProps,
} from "shared/types/fact-table";
import { PanelSection } from "@/components/DetailsPanel";
import {
  OwnerField,
  PanelEditButton,
  PanelText,
  ProjectsField,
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
import { FormMetricType } from "./metricFormTranslation";

type RailField = "tags" | "projects" | "owner";

// A saved metric's details under the rail's preview. Each row edits on its
// own, in a modal that saves at once.
export default function MetricDetailsRail({
  metric,
  type,
  onEditType,
  canEdit,
  blockedReason,
}: {
  metric: FactMetricInterface;
  // As edited; null for a definition the editor can't show.
  type: FormMetricType | null;
  // Goes to the page's type field, opening editing if need be.
  onEditType: (() => void) | null;
  // Shows the pencils, which `blockedReason` disables.
  canEdit: boolean;
  blockedReason: string | null;
}) {
  const { apiCall } = useAuth();
  const { getDatasourceById, mutateDefinitions } = useDefinitions();
  const permissionsUtil = usePermissionsUtil();
  const [editing, setEditing] = useState<RailField | null>(null);
  const close = () => setEditing(null);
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
        <ProjectsField
          projects={metric.projects ?? []}
          action={pencil("Edit projects", "projects")}
        />
        <OwnerField
          owner={metric.owner}
          action={pencil("Edit owner", "owner")}
        />
        {type ? (
          <Metadata
            size="sm"
            stacked
            label="Metric Type"
            value={<PanelText>{TYPE_LABELS[type]}</PanelText>}
            action={
              onEditType ? (
                <PanelEditButton
                  label="Edit metric type"
                  onClick={onEditType}
                />
              ) : null
            }
          />
        ) : null}
        <Metadata
          size="sm"
          stacked
          label="Data Source"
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
