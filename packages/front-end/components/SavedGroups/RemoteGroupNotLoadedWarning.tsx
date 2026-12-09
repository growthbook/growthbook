import { Fragment } from "react";
import { getEnvironmentsUsingUpload, getUsedUploadVersions } from "shared/util";
import { ApiSavedGroupUpload } from "shared/validators";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import { useDefinitions } from "@/services/DefinitionsContext";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";

/**
 * For "not in group" checks: warns when an upload the remote group uses (the
 * default or an environment's own) hasn't been loaded by any data store, since
 * lookups then can't tell the group is missing and the check can match
 * everyone.
 */
export default function RemoteGroupNotLoadedWarning({
  groupId,
}: {
  groupId: string;
}) {
  const { getSavedGroupById } = useDefinitions();
  const group = getSavedGroupById(groupId);
  const environmentIds = useEnvironments().map((e) => e.id);
  // Overrides on deleted environments aren't loaded, so they don't count
  const versions =
    group?.type === "remote"
      ? getUsedUploadVersions(group, environmentIds)
      : [];
  const { data } = useApi<{ uploads: ApiSavedGroupUpload[] }>(
    `/saved-groups/${groupId}/uploads?versions=${versions.join(",")}`,
    { shouldRun: () => versions.length > 0 },
  );

  // Groups without uploads keep their IDs in the customer's own storage
  if (!group || !versions.length || !data) return null;
  const notLoaded = data.uploads.filter(
    (u) => !u.loads.some((l) => l.status.type === "loaded"),
  );
  if (!notLoaded.length) return null;

  const name = (
    <Link href={`/saved-groups/${group.id}`} target="_blank">
      {group.groupName}
    </Link>
  );
  return (
    <HelperText status="warning" size="sm" mt="1">
      <span>
        {notLoaded.map((upload) => {
          // The default upload also covers environments that override to it
          const environments =
            upload.version === group.currentUploadVersion
              ? []
              : getEnvironmentsUsingUpload(group, upload.version);
          const where = environments.length
            ? ` for ${environments.join(", ")}`
            : "";
          // Failed and invalid loads won't finish on their own
          const failed = upload.loads.some(
            (l) => l.status.type === "failed" || l.status.type === "invalid",
          );
          return (
            <Fragment key={upload.version}>
              {failed ? (
                <>
                  Loading {name}
                  {where} failed in a data store.
                </>
              ) : (
                <>
                  {name}
                  {where} hasn&apos;t been loaded by any data store yet.
                </>
              )}{" "}
            </Fragment>
          );
        })}
        Until {notLoaded.length > 1 ? "they're" : "it's"} loaded, &quot;not in
        group&quot; checks for {name} match everyone.
      </span>
    </HelperText>
  );
}
