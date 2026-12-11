import { useState } from "react";
import { useSWRConfig } from "swr";
import { Box, Flex } from "@radix-ui/themes";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import {
  dataSourceEnvironmentsFromForwarder,
  getDataSourceEnvironments,
} from "shared/util";
import Heading from "@/ui/Heading";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import HelperText from "@/ui/HelperText";
import { useDefinitions } from "@/services/DefinitionsContext";
import Link from "@/ui/Link";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import MultiSelectField from "@/ui/MultiSelectField";
import { GBEdit } from "@/components/Icons";
import Tooltip from "@/ui/Tooltip";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";

export function EditDataSourceEnvironmentsModal({
  datasource,
  close,
  onSave,
}: {
  datasource: Pick<DataSourceInterfaceWithParams, "id" | "environments">;
  close: () => void;
  onSave: () => void;
}) {
  const { apiCall } = useAuth();
  const environments = useEnvironments();
  // Deleted environments are dropped, or the save would be rejected
  const [selected, setSelected] = useState<string[]>(() =>
    (datasource.environments ?? []).filter((id) =>
      environments.some((e) => e.id === id),
    ),
  );

  return (
    <ModalStandard
      trackingEventModalType="edit-data-source-environments"
      header="Edit Environments"
      open={true}
      close={close}
      submit={async () => {
        await apiCall(`/datasource/${datasource.id}`, {
          method: "PUT",
          body: JSON.stringify({ environments: selected }),
        });
        onSave();
      }}
      cta="Save"
    >
      <MultiSelectField
        size="md"
        label="Environments"
        placeholder="All Environments"
        value={selected}
        options={environments.map((e) => ({ label: e.id, value: e.id }))}
        onChange={setSelected}
        maxMenuHeight={160}
        helpText="Leave empty for all environments."
      />
      {/* The menu opens inside the modal body, so it needs room below */}
      <Box height="170px" />
    </ModalStandard>
  );
}

/**
 * The environments a Data Source holds, with an edit action. An Event
 * Forwarder Data Source shows its forwarder's environments, edited there.
 */
export default function DataSourceEnvironmentBadges({
  datasource,
  canEdit,
  onEdit,
  onEditForwarder,
}: {
  datasource: Pick<
    DataSourceInterfaceWithParams,
    "environments" | "eventForwarderConfig"
  >;
  canEdit: boolean;
  onEdit: () => void;
  onEditForwarder: () => void;
}) {
  const environments = getDataSourceEnvironments(datasource);
  const fromForwarder = dataSourceEnvironmentsFromForwarder(datasource);

  return (
    <Flex align="center" gap="1" wrap="wrap">
      <Text size="sm" color="text-mid">
        Environments:
      </Text>
      {environments.length ? (
        environments.map((e) => (
          <Badge key={e} label={e} color="gray" variant="soft" />
        ))
      ) : (
        <Badge label="All Environments" color="gray" variant="soft" />
      )}
      {canEdit &&
        (fromForwarder ? (
          <Tooltip content="Set in the Event Forwarder settings">
            <Link
              aria-label="Edit Event Forwarder environments"
              onClick={(e) => {
                e.preventDefault();
                onEditForwarder();
              }}
            >
              <GBEdit />
            </Link>
          </Tooltip>
        ) : (
          <Link
            aria-label="Edit environments"
            onClick={(e) => {
              e.preventDefault();
              onEdit();
            }}
          >
            <GBEdit />
          </Link>
        ))}
    </Flex>
  );
}

/**
 * A one-line summary of the Data Source's environments with an Edit popover,
 * for places that change the Data Source in passing, like the feature usage
 * query modal.
 */
export function DataSourceEnvironmentsLine({
  datasource,
  canEdit,
}: {
  datasource: Pick<
    DataSourceInterfaceWithParams,
    "id" | "environments" | "eventForwarderConfig"
  >;
  canEdit: boolean;
}) {
  const { apiCall, orgId } = useAuth();
  const { mutate } = useSWRConfig();
  const { mutateDefinitions } = useDefinitions();
  const orgEnvironments = useEnvironments();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>(
    datasource.environments ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The caller's copy of the Data Source may not refresh after a save
  const [saved, setSaved] = useState<string[] | null>(null);
  const current = saved ?? datasource.environments ?? [];
  // The saved list the unsaved choices started from
  const [draftBase, setDraftBase] = useState<string[]>(current);

  const environments = getDataSourceEnvironments({
    ...datasource,
    environments: current,
  });
  const fromForwarder = dataSourceEnvironmentsFromForwarder(datasource);

  return (
    <Flex align="center" gap="1" wrap="wrap">
      <Text size="sm" color="text-mid">
        Environments:
      </Text>
      {environments.length ? (
        environments.map((e) => (
          <Badge key={e} label={e} color="gray" variant="soft" />
        ))
      ) : (
        <Badge label="All Environments" color="gray" variant="soft" />
      )}
      {fromForwarder ? (
        <Text size="sm" color="text-mid">
          (set in the Event Forwarder)
        </Text>
      ) : null}
      {canEdit && !fromForwarder && (
        <Popover
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (o) {
              // Keeps what was checked before an accidental close, unless the
              // saved list changed since. Deleted environments are dropped,
              // or the save would be rejected.
              const changed =
                JSON.stringify(draftBase) !== JSON.stringify(current);
              if (changed) setDraftBase(current);
              setSelected((prev) =>
                (changed ? current : prev).filter((id) =>
                  orgEnvironments.some((e) => e.id === id),
                ),
              );
              setError(null);
            }
          }}
          trigger={
            <Link size="sm" aria-label="Edit environments">
              Edit
            </Link>
          }
          content={
            <Flex direction="column" gap="2" minWidth="220px">
              <Heading as="h4" size="xs" mb="0">
                Environments Stored in This Data Source
              </Heading>
              <Text size="sm" color="text-mid">
                Leave all unchecked for all environments.
              </Text>
              {orgEnvironments.map((e) => (
                <Checkbox
                  key={e.id}
                  label={e.id}
                  value={selected.includes(e.id)}
                  setValue={(checked) =>
                    setSelected((prev) =>
                      checked
                        ? [...prev, e.id]
                        : prev.filter((id) => id !== e.id),
                    )
                  }
                />
              ))}
              {error && <HelperText status="error">{error}</HelperText>}
              <Flex justify="end">
                <Button
                  size="sm"
                  loading={saving}
                  onClick={async () => {
                    setSaving(true);
                    setError(null);
                    try {
                      await apiCall(`/datasource/${datasource.id}`, {
                        method: "PUT",
                        body: JSON.stringify({ environments: selected }),
                      });
                      setSaved(selected);
                      setDraftBase(selected);
                      // Also the Data Source page's own copy, which drives its header
                      await Promise.all([
                        mutateDefinitions(),
                        mutate(`${orgId}::/datasource/${datasource.id}`),
                      ]);
                      setOpen(false);
                    } catch (e) {
                      setError(e instanceof Error ? e.message : String(e));
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  Save environments
                </Button>
              </Flex>
            </Flex>
          }
        />
      )}
    </Flex>
  );
}
