import { useState } from "react";
import { useRouter } from "next/router";
import { populationEndpoints } from "shared/api-endpoints";
import { ApiPopulation } from "shared/validators";
import { getPopulationStepInputs } from "shared/populations";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  MoreMenuTrigger,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import { useRestApiCall } from "@/services/restApi";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";

export default function PopulationMoreMenu({
  population,
  onDuplicated,
  onDeleted,
  onAuditLog,
  inTable = false,
}: {
  population: ApiPopulation;
  onDuplicated: (copy: ApiPopulation) => Promise<unknown> | void;
  onDeleted: () => Promise<unknown> | void;
  onAuditLog?: () => void;
  inTable?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const restApiCall = useRestApiCall();
  const permissionsUtil = usePermissionsUtil();

  const canEdit = permissionsUtil.canUpdatePopulation(population, {});
  const duplicateSteps = permissionsUtil.canCreatePopulation(population)
    ? getPopulationStepInputs(population.steps)
    : null;
  const canDuplicate = duplicateSteps !== null;
  const canDelete = permissionsUtil.canDeletePopulation(population);
  if (!canEdit && !canDuplicate && !canDelete && !onAuditLog) return null;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      trigger={
        inTable ? (
          <RowMenuTrigger label={`Actions for ${population.name}`} />
        ) : (
          <MoreMenuTrigger label="Population actions" />
        )
      }
      menuPlacement="end"
      variant="soft"
    >
      {canEdit && (
        <DropdownMenuItem
          onClick={() => {
            setOpen(false);
            router.push(`/populations/${population.id}/edit`);
          }}
        >
          Edit
        </DropdownMenuItem>
      )}
      {onAuditLog && (
        <DropdownMenuItem
          onClick={() => {
            setOpen(false);
            onAuditLog();
          }}
        >
          Audit log
        </DropdownMenuItem>
      )}
      {duplicateSteps && (
        <DropdownMenuItem
          keepOpenWhileLoading
          onClick={async () => {
            const { population: copy } = await restApiCall(
              populationEndpoints.createPopulation,
              {
                body: {
                  name: `${population.name} (copy)`,
                  description: population.description,
                  projects: population.projects,
                  datasource: population.datasource,
                  userIdTypes: population.userIdTypes,
                  steps: duplicateSteps,
                },
              },
            );
            await onDuplicated(copy);
          }}
        >
          Duplicate
        </DropdownMenuItem>
      )}
      {(canEdit || onAuditLog || canDuplicate) && canDelete && (
        <DropdownMenuSeparator />
      )}
      {canDelete && (
        <DropdownMenuItem
          color="red"
          confirmation={{
            confirmationTitle: "Delete Population",
            cta: "Delete",
            ctaColor: "red",
            getConfirmationContent: async () =>
              `Are you sure you want to delete "${population.name}"? This can't be undone.`,
            submit: async () => {
              await restApiCall(populationEndpoints.deletePopulation, {
                params: { id: population.id },
              });
              await onDeleted();
            },
            closeDropdown: () => setOpen(false),
          }}
        >
          Delete
        </DropdownMenuItem>
      )}
    </DropdownMenu>
  );
}
