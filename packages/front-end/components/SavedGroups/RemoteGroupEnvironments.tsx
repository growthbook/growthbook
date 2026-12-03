import { Box, Flex } from "@radix-ui/themes";
import {
  getEnvironmentUploadVersion,
  getUsedUploadVersions,
} from "shared/util";
import { SavedGroupInterface } from "shared/types/saved-group";
import { ApiSavedGroupUpload } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import {
  LOAD_REPORT_POLL_MS,
  LoadSummary,
  isAwaitingLoads,
} from "@/components/SavedGroups/RemoteSavedGroupUploadDetailsModal";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Tooltip from "@/ui/Tooltip";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

/**
 * Which upload each environment uses in the viewed revision, and what the data
 * stores serving it report. Changing one goes through `onChange` (the normal
 * edit flow).
 */
export default function RemoteGroupEnvironments({
  savedGroup,
  changeDisabledReason,
  onChange,
}: {
  /** The group as the viewed revision has it. */
  savedGroup: SavedGroupInterface;
  changeDisabledReason: string | null;
  onChange: (environment: string) => void;
}) {
  const environments = useEnvironments();
  const versions = getUsedUploadVersions(savedGroup);
  const defaultVersion = savedGroup.currentUploadVersion;
  const { data, error } = useApi<{ uploads: ApiSavedGroupUpload[] }>(
    `/saved-groups/${savedGroup.id}/uploads?versions=${versions.join(",")}`,
    {
      shouldRun: () => versions.length > 0,
      refreshInterval: (latest) =>
        latest?.uploads.some(isAwaitingLoads) ? LOAD_REPORT_POLL_MS : 0,
    },
  );

  // Older loaders, and loaders without an environment, don't report one, so
  // their loads aren't in any row above
  const untaggedStores = new Set(
    data?.uploads
      .find((u) => u.version === defaultVersion)
      ?.loads.filter((l) => !l.environment)
      .map((l) => l.storeId),
  ).size;

  return (
    <Box mb="5">
      <Flex direction="column" gap="1" mb="3">
        <Heading size="md" as="h2" mb="0">
          Uploads by Environment
        </Heading>
        <Text color="text-mid">
          Each environment uses the default upload unless it has its own. Rules
          use this Saved Group the same way everywhere.
        </Text>
      </Flex>
      {error && (
        <Callout status="error" size="sm" mb="3">
          Could not load uploads: {error.message}
        </Callout>
      )}
      <Table variant="list">
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Environment</TableColumnHeader>
            <TableColumnHeader>Upload</TableColumnHeader>
            <TableColumnHeader>IDs</TableColumnHeader>
            <TableColumnHeader>Source</TableColumnHeader>
            <TableColumnHeader>Data stores</TableColumnHeader>
            <TableColumnHeader />
          </TableRow>
        </TableHeader>
        <TableBody>
          {environments.map(({ id }) => {
            const override = savedGroup.environmentOverrides?.[id];
            const version = getEnvironmentUploadVersion(savedGroup, id);
            const upload =
              version === null
                ? undefined
                : data?.uploads.find((u) => u.version === version);
            const idCount =
              upload?.status.type === "valid"
                ? upload.status.idCount
                : undefined;
            return (
              <TableRow key={id} align="center">
                <TableCell>
                  <Text weight="medium">{id}</Text>
                </TableCell>
                <TableCell>
                  {version === null ? (
                    <Text color="text-low">None</Text>
                  ) : (
                    `Version ${version}`
                  )}
                </TableCell>
                <TableCell>
                  {version === null
                    ? "0"
                    : idCount !== undefined
                      ? idCount.toLocaleString()
                      : ""}
                </TableCell>
                <TableCell>
                  {!override ? (
                    <Badge label="Default" color="gray" variant="soft" />
                  ) : override.uploadVersion === null ? (
                    <Badge label="No IDs" color="amber" variant="soft" />
                  ) : (
                    <Badge label="Own upload" color="blue" variant="soft" />
                  )}
                </TableCell>
                <TableCell>
                  {version === null ? (
                    <Text color="text-low">Nothing to load</Text>
                  ) : upload ? (
                    <LoadSummary
                      loads={upload.loads.filter((l) => l.environment === id)}
                      idCount={idCount}
                    />
                  ) : null}
                </TableCell>
                <TableCell>
                  <Tooltip
                    content={changeDisabledReason ?? ""}
                    enabled={!!changeDisabledReason}
                  >
                    {/* A disabled button gets no hover events, so the tooltip
                        wraps a span */}
                    <span>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Change the upload for ${id}`}
                        disabled={!!changeDisabledReason}
                        onClick={() => onChange(id)}
                      >
                        Change
                      </Button>
                    </span>
                  </Tooltip>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {untaggedStores > 0 && (
        <Text as="p" size="sm" color="text-low" mt="2">
          {untaggedStores === 1
            ? "1 data store with no environment set loads"
            : `${untaggedStores} data stores with no environment set load`}{" "}
          the default upload (Version {defaultVersion}).
        </Text>
      )}
    </Box>
  );
}
