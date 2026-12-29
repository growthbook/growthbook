import { useState } from "react";
import { Flex, Grid } from "@radix-ui/themes";
import {
  ApiSavedGroupUpload,
  SavedGroupUploadDetails,
} from "shared/validators";
import { SavedGroupEnvironmentOverrides } from "shared/types/saved-group";
import useApi from "@/hooks/useApi";
import { useEnvironments } from "@/services/features";
import RadioCards from "@/ui/RadioCards";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import { Select, SelectItem } from "@/ui/Select";
import Button from "@/ui/Button";
import { useAuth } from "@/services/auth";

/** How many uploads the version picker loads at a time. */
const UPLOADS_PAGE = 50;

/** Where a new upload is used: as the default, or in some environments. */
export type UploadTarget = { environments: string[] | null };

/** The choice after an upload is validated, for `SavedGroupForm`. */
export function UseUploadTargetFields({
  savedGroupId,
  version,
  environmentOverrides,
  target,
  setTarget,
}: {
  savedGroupId: string;
  version: number;
  /** The overrides before this change. */
  environmentOverrides: SavedGroupEnvironmentOverrides;
  target: UploadTarget;
  setTarget: (target: UploadTarget) => void;
}) {
  const environments = useEnvironments();
  const { data } = useApi<SavedGroupUploadDetails>(
    `/saved-groups/${savedGroupId}/uploads/${version}`,
  );
  const status = data?.upload.status;
  // Already set to this version, so choosing them changes nothing
  const usesVersion = (env: string) =>
    environmentOverrides[env]?.uploadVersion === version;
  const selected = target.environments ?? [];

  return (
    <Flex direction="column" gap="3" mb="3">
      <Text as="p">
        {data?.upload.fileName ?? `Version ${version}`}
        {status?.type === "valid" &&
          ` · ${status.idCount.toLocaleString()} IDs`}
      </Text>
      <RadioCards
        width="100%"
        value={target.environments ? "environments" : "default"}
        setValue={(v) =>
          setTarget({
            environments:
              v === "default"
                ? null
                : environments.map((e) => e.id).filter(usesVersion),
          })
        }
        options={[
          {
            value: "default",
            label: "As the default",
            description: "Every environment without an override uses it.",
          },
          {
            value: "environments",
            label: "For specific environments",
            description: "The others keep their current upload.",
            selectedContent: (
              <Grid columns="2" gap="2" mt="2">
                {environments.map(({ id }) => (
                  <Checkbox
                    key={id}
                    label={usesVersion(id) ? `${id} (uses it)` : id}
                    value={usesVersion(id) || selected.includes(id)}
                    disabled={usesVersion(id)}
                    setValue={(checked) =>
                      setTarget({
                        environments: checked
                          ? [...selected, id]
                          : selected.filter((e) => e !== id),
                      })
                    }
                  />
                ))}
              </Grid>
            ),
          },
        ]}
      />
    </Flex>
  );
}

/** What one environment uses: the default, its own upload, or no IDs. */
export type EnvironmentUploadChoice =
  | { type: "default" }
  | { type: "own"; version: number | null }
  | { type: "none" };

export function environmentUploadChoice(
  override: SavedGroupEnvironmentOverrides[string] | undefined,
): EnvironmentUploadChoice {
  if (!override) return { type: "default" };
  if (override.uploadVersion === null) return { type: "none" };
  return { type: "own", version: override.uploadVersion };
}

/** The override a choice stands for; `null` uses the default. */
export function environmentUploadOverride(
  choice: EnvironmentUploadChoice,
): SavedGroupEnvironmentOverrides[string] | null {
  if (choice.type === "default") return null;
  if (choice.type === "none") return { uploadVersion: null };
  return choice.version === null ? null : { uploadVersion: choice.version };
}

/** The environment upload dialog's fields, for `SavedGroupForm`. */
export function EnvironmentUploadFields({
  savedGroupId,
  environment,
  defaultVersion,
  choice,
  setChoice,
}: {
  savedGroupId: string;
  environment: string;
  defaultVersion: number | undefined;
  choice: EnvironmentUploadChoice;
  setChoice: (choice: EnvironmentUploadChoice) => void;
}) {
  const { data, error } = useApi<{
    uploads: ApiSavedGroupUpload[];
    total: number;
  }>(`/saved-groups/${savedGroupId}/uploads?limit=${UPLOADS_PAGE}&offset=0`);
  const { apiCall } = useAuth();
  const [olderError, setOlderError] = useState<string | null>(null);
  // Pages after the newest, loaded when the user asks for them
  const [older, setOlder] = useState<ApiSavedGroupUpload[]>([]);
  // Once per version, in case the first page refreshed after a newer upload
  const loaded = [...(data?.uploads ?? []), ...older].filter(
    (u, i, all) => all.findIndex((o) => o.version === u.version) === i,
  );
  const hasOlder = !!data && data.total > loaded.length;
  const loadOlder = async () => {
    const page = await apiCall<{ uploads: ApiSavedGroupUpload[] }>(
      `/saved-groups/${savedGroupId}/uploads?limit=${UPLOADS_PAGE}&offset=${loaded.length}`,
    );
    setOlder((o) => [...o, ...page.uploads]);
  };
  // An older chosen version that isn't loaded yet is fetched on its own
  const chosen = choice.type === "own" ? choice.version : null;
  const chosenMissing =
    chosen !== null && !!data && !loaded.some((u) => u.version === chosen);
  const { data: chosenData } = useApi<{ uploads: ApiSavedGroupUpload[] }>(
    `/saved-groups/${savedGroupId}/uploads?versions=${chosen}`,
    { shouldRun: () => chosenMissing },
  );
  const valid = [
    ...loaded,
    ...(chosenMissing ? (chosenData?.uploads ?? []) : []),
  ].filter((u) => u.status.type === "valid");
  const label = (u: ApiSavedGroupUpload) =>
    [
      `Version ${u.version}`,
      u.fileName,
      u.status.type === "valid" && `${u.status.idCount.toLocaleString()} IDs`,
    ]
      .filter(Boolean)
      .join(" · ");
  const defaultUpload = valid.find((u) => u.version === defaultVersion);

  return (
    <Flex direction="column" gap="3" mb="3">
      <Text as="p">
        Rules in {environment} keep using this Saved Group. This only changes
        which IDs {environment}&apos;s loader loads.
      </Text>
      <RadioCards
        width="100%"
        value={choice.type}
        setValue={(v) =>
          setChoice(
            v === "own"
              ? {
                  type: "own",
                  version: choice.type === "own" ? choice.version : null,
                }
              : { type: v === "none" ? "none" : "default" },
          )
        }
        options={[
          {
            value: "default",
            label: "Use the default",
            description:
              defaultVersion === undefined
                ? "The group has no default upload yet."
                : `${defaultUpload ? label(defaultUpload) : `Version ${defaultVersion}`}. Follows the default when it changes.`,
          },
          {
            value: "own",
            label: "Override with a specific version",
            description: "Stays on this version until you change it.",
            selectedContent: (
              <Flex direction="column" mt="2">
                {error ? (
                  <Callout status="error" size="sm">
                    Could not load uploads: {error.message}
                  </Callout>
                ) : !data ? (
                  <Text color="text-low">Loading uploads…</Text>
                ) : !valid.length ? (
                  <HelperText status="warning" size="sm">
                    No valid uploads yet. Upload a CSV, or wait for one to
                    finish validating.
                  </HelperText>
                ) : (
                  <Select
                    label="Version"
                    placeholder="Choose a version"
                    value={
                      choice.type === "own" && choice.version !== null
                        ? String(choice.version)
                        : undefined
                    }
                    setValue={(v) =>
                      setChoice({ type: "own", version: Number(v) })
                    }
                  >
                    {valid.map((u) => (
                      <SelectItem key={u.version} value={String(u.version)}>
                        {label(u)}
                      </SelectItem>
                    ))}
                  </Select>
                )}
                {hasOlder && (
                  <Flex mt="2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={loadOlder}
                      setError={setOlderError}
                    >
                      Load older versions
                    </Button>
                  </Flex>
                )}
                {olderError && (
                  <HelperText status="error" size="sm" mt="1">
                    Could not load older versions: {olderError}
                  </HelperText>
                )}
              </Flex>
            ),
          },
          {
            value: "none",
            label: "No IDs",
            description: `Nothing is loaded in ${environment}, and the group matches nobody there.`,
          },
        ]}
      />
    </Flex>
  );
}
