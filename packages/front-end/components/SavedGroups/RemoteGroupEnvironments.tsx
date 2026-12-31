import { Flex } from "@radix-ui/themes";
import { datetime } from "shared/dates";
import {
  formatByteSizeString,
  getEnvironmentUploadVersion,
  getUsedUploadVersions,
} from "shared/util";
import { SavedGroupInterface } from "shared/types/saved-group";
import { ApiSavedGroupUpload } from "shared/validators";
import useApi from "@/hooks/useApi";
import {
  DefaultUploadBadge,
  UploadStatusBadge,
} from "@/components/SavedGroups/RemoteSavedGroupUploadDetailsModal";
import { useEnvironments } from "@/services/features";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

function OverrideBadge() {
  return <Badge label="Override" color="blue" variant="soft" radius="full" />;
}

/**
 * Which upload each environment uses in the viewed revision. Changing one goes
 * through `onChange` (the normal edit flow).
 */
export default function RemoteGroupEnvironments({
  savedGroup,
  changeDisabledReason,
  onChange,
  stickyTop,
}: {
  /** The group as the viewed revision has it. */
  savedGroup: SavedGroupInterface;
  changeDisabledReason: string | null;
  onChange: (environment: string) => void;
  /** Where the table header pins, below the page's own sticky rows. */
  stickyTop: number;
}) {
  const environments = useEnvironments();
  const versions = getUsedUploadVersions(savedGroup);
  const { data, error } = useApi<{ uploads: ApiSavedGroupUpload[] }>(
    `/saved-groups/${savedGroup.id}/uploads?versions=${versions.join(",")}`,
    { shouldRun: () => versions.length > 0 },
  );

  // Nothing to show until the group has a default upload or an override
  if (
    savedGroup.currentUploadVersion === undefined &&
    !Object.keys(savedGroup.environmentOverrides ?? {}).length
  ) {
    return null;
  }

  return (
    <Flex direction="column" gap="3" mb="5">
      <Flex direction="column" gap="1">
        <Heading size="md" as="h2" mb="0">
          Environments
        </Heading>
        <Text color="text-mid">
          Each environment uses the default upload unless it has an override.
          Use an override to load different values in an environment, such as a
          smaller list for testing.
        </Text>
      </Flex>
      {error && (
        <Callout status="error" size="sm">
          Could not load uploads: {error.message}
        </Callout>
      )}
      <Table variant="list" stickyTopOffset={stickyTop}>
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Environment</TableColumnHeader>
            <TableColumnHeader>Upload</TableColumnHeader>
            <TableColumnHeader>Status</TableColumnHeader>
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
            return (
              <TableRow key={id} align="center">
                <TableCell>
                  <Text weight="medium">{id}</Text>
                </TableCell>
                <TableCell>
                  {version === null ? (
                    <Flex align="center" gap="2">
                      <Badge
                        label="No IDs"
                        color="amber"
                        variant="soft"
                        radius="full"
                      />
                      {override && <OverrideBadge />}
                    </Flex>
                  ) : (
                    <Flex align="center" gap="2">
                      <Tooltip
                        enabled={!!upload}
                        content={
                          upload && (
                            <Flex direction="column">
                              <Text>{upload.fileName ?? "Unnamed"}</Text>
                              <Text>{formatByteSizeString(upload.size)}</Text>
                              <Text>
                                Uploaded {datetime(upload.dateCreated)}
                              </Text>
                            </Flex>
                          )
                        }
                      >
                        {/* Focusable so keyboard users can open the tooltip */}
                        <span tabIndex={upload ? 0 : undefined}>
                          Version {version}
                        </span>
                      </Tooltip>
                      {override ? <OverrideBadge /> : <DefaultUploadBadge />}
                    </Flex>
                  )}
                </TableCell>
                <TableCell>
                  {upload ? (
                    <UploadStatusBadge status={upload.status} />
                  ) : (
                    // Once loaded, a missing version was deleted
                    version !== null &&
                    data && (
                      <HelperText status="warning" size="sm">
                        Deleted
                      </HelperText>
                    )
                  )}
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
    </Flex>
  );
}
