import { useForm } from "react-hook-form";
import { Environment } from "shared/types/organization";
import React, { useMemo, useState } from "react";
import {
  DEFAULT_ENVIRONMENT_IDS,
  guessIsProductionEnvironment,
  isProductionEnvironment,
} from "shared/util";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import { useUser } from "@/services/UserContext";
import useOrgLimits from "@/hooks/useOrgLimits";
import MultiSelectField from "@/ui/MultiSelectField";
import { useDefinitions } from "@/services/DefinitionsContext";
import useSDKConnections from "@/hooks/useSDKConnections";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Field from "@/components/Forms/Field";
import Checkbox from "@/ui/Checkbox";
import PremiumCallout from "@/ui/PremiumCallout";
import SelectField from "@/components/Forms/SelectField";
import UpgradeModal from "@/components/Settings/UpgradeModal";
import { DocLink } from "@/components/DocLink";
import Callout from "@/ui/Callout";

export default function EnvironmentModal({
  existing,
  close,
  onSuccess,
}: {
  existing: Partial<Environment>;
  close: () => void;
  onSuccess: () => void;
}) {
  const form = useForm<Partial<Environment>>({
    defaultValues: {
      id: existing.id || "",
      description: existing.description || "",
      toggleOnList: existing.toggleOnList || false,
      defaultState: existing.defaultState ?? true,
      projects: existing.projects || [],
      parent: existing.parent,
      isProduction: isProductionEnvironment({
        ...existing,
        id: existing.id ?? "",
      }),
    },
  });
  const [isProductionTouched, setIsProductionTouched] = useState(false);
  const { apiCall } = useAuth();
  const environments = useEnvironments();

  const { data: sdkConnectionData } = useSDKConnections({
    includeArchived: true,
  });
  const sdkConnections = useMemo(() => {
    if (!existing.id) return [];
    if (!sdkConnectionData?.connections) return [];
    return sdkConnectionData?.connections?.filter((c) => {
      return c.environment === existing.id;
    });
  }, [sdkConnectionData, existing.id]);

  const selectedProjects = form.watch("projects") ?? [];
  const removedProjects = (existing?.projects ?? []).filter(
    (p) => !selectedProjects.includes(p),
  );
  const addedProjects = selectedProjects.filter(
    (p) => !(existing?.projects ?? []).includes(p),
  );
  const hasMoreSpecificProjectFilter =
    (removedProjects.length > 0 && selectedProjects.length > 0) ||
    ((existing?.projects ?? []).length === 0 && addedProjects.length > 0);

  const { refreshOrganization } = useUser();

  const { supportsCustomEnvironments } = useOrgLimits();
  const customEnvironmentsAllowed = supportsCustomEnvironments();

  const { projects } = useDefinitions();

  const newEnvironmentOptions = DEFAULT_ENVIRONMENT_IDS.filter(
    (id) => !environments.some((e) => e.id === id),
  ).map((id) => ({
    label: id,
    value: id,
  }));

  // Nothing creatable under the plan — offer the upgrade path instead
  if (
    !existing.id &&
    !customEnvironmentsAllowed &&
    !newEnvironmentOptions.length
  ) {
    return (
      <UpgradeModal
        close={close}
        source="environment limit"
        commercialFeature="custom-environments"
      />
    );
  }

  const projectsOptions = projects.map((p) => ({
    label: p.name,
    value: p.id,
  }));

  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      close={close}
      header={
        existing.id
          ? `Edit ${existing.id} Environment`
          : "Create New Environment"
      }
      submit={validatedSubmit(form, async (value) => {
        const newEnvs = [...environments];

        if (existing.id) {
          const env = newEnvs.filter((e) => e.id === existing.id)[0];
          if (!env) throw new Error("Could not edit environment");
          await apiCall(`/environment/${existing.id}`, {
            method: "PUT",
            body: JSON.stringify({
              environment: {
                description: value.description,
                toggleOnList: value.toggleOnList,
                defaultState: value.defaultState,
                projects: value.projects,
                isProduction: value.isProduction,
              },
            }),
          });
        } else {
          if (!value.id?.match(/^[A-Za-z][A-Za-z0-9_-]*$/)) {
            throw new Error(
              "Environment id is invalid. Must start with a letter and can only contain letters, numbers, hyphens, and underscores.",
            );
          }
          if (newEnvs.find((e) => e.id === value.id)) {
            throw new Error("Environment id is already in use");
          }
          const newEnv: Environment = {
            id: value.id?.toLowerCase() || "",
            description: value.description || "",
            toggleOnList: value.toggleOnList,
            defaultState: value.defaultState,
            projects: value.projects,
            parent: value.parent,
            isProduction: value.isProduction,
          };
          await apiCall(`/environment`, {
            method: "POST",
            body: JSON.stringify({
              environment: newEnv,
            }),
          });
        }

        // Update environments list in UI
        await refreshOrganization();

        onSuccess();
      })}
    >
      <Flex direction="column" gap="6">
        <Flex direction="column" gap="4">
          {!existing.id && (
            <SelectField
              value={form.watch("id") || ""}
              options={newEnvironmentOptions}
              sort={false}
              createable={customEnvironmentsAllowed}
              placeholder={
                customEnvironmentsAllowed ? "Select or type..." : undefined
              }
              isClearable
              formatCreateLabel={(value) =>
                `Use custom environment name "${value}"`
              }
              onChange={(value) => {
                form.setValue("id", value);
                if (!isProductionTouched) {
                  form.setValue(
                    "isProduction",
                    guessIsProductionEnvironment(value),
                  );
                }
                if (!DEFAULT_ENVIRONMENT_IDS.includes(value)) {
                  form.setValue("parent", undefined);
                }
              }}
              maxLength={30}
              required
              pattern="^[A-Za-z][A-Za-z0-9_-]*$"
              title="Must start with a letter. Can only contain letters, numbers, hyphens, and underscores. No spaces or special characters."
              label="Id"
              containerStyle={flush}
              helpText={
                customEnvironmentsAllowed ? (
                  <>
                    <div>
                      Only letters, numbers, hyphens, and underscores allowed.
                      No spaces.
                    </div>
                    <div>
                      Valid examples: <code>prod</code>, <code>qa-1</code>,{" "}
                      <code>john_dev</code>
                    </div>
                  </>
                ) : undefined
              }
            />
          )}
          {!existing.id && !customEnvironmentsAllowed && (
            <PremiumCallout
              commercialFeature="custom-environments"
              id="environment-plan-limit"
            >
              Your plan only supports the default environments.
            </PremiumCallout>
          )}
          <Field
            label="Description"
            {...form.register("description")}
            placeholder=""
            textarea
            containerStyle={flush}
          />
          <Checkbox
            id="isProduction"
            label="This is a production environment"
            value={!!form.watch("isProduction")}
            setValue={(value) => {
              setIsProductionTouched(true);
              form.setValue("isProduction", value);
            }}
          />
          {!existing.id && (
            <SelectField
              label="Parent"
              value={form.watch("parent") || ""}
              onChange={(value) => {
                form.setValue("parent", value || undefined);
              }}
              options={environments.map((e) => ({ label: e.id, value: e.id }))}
              isClearable
              containerStyle={flush}
              disabled={
                !DEFAULT_ENVIRONMENT_IDS.includes(form.watch("id") || "")
              }
              helpText={
                <>
                  <div>
                    Environment to inherit Feature Rules from.{" "}
                    {`Only allowed when creating one of the default environments.`}
                  </div>
                  <div>
                    For programmatic control of environment inheritance, use the{" "}
                    <DocLink useRadix={false} docSection="apiPostEnvironment">
                      API endpoint instead
                    </DocLink>
                  </div>
                </>
              }
            />
          )}
          <Flex direction="column" gap="2">
            <MultiSelectField
              legacyHeight
              label="Projects"
              placeholder="All Projects"
              value={form.watch("projects") || []}
              onChange={(projects) => form.setValue("projects", projects)}
              options={projectsOptions}
              sort={false}
              closeMenuOnSelect={true}
              containerStyle={flush}
            />
            {hasMoreSpecificProjectFilter && sdkConnections.length > 0 && (
              <Callout status="warning">
                You have made the projects filter more restrictive than before.{" "}
                {sdkConnections.length} SDK Connection
                {sdkConnections.length === 1 ? "" : "s"} using this environment
                may be impacted.
              </Callout>
            )}
          </Flex>
        </Flex>
        <Flex direction="column" gap="4">
          <Checkbox
            id="defaultToggle"
            label="Enable new features here by default"
            description="Pre-selected when someone creates a feature"
            value={!!form.watch("defaultState")}
            setValue={(value) => form.setValue("defaultState", value)}
          />
          <Checkbox
            id="toggle"
            label="Show on the features list"
            description="Adds a column showing whether each feature is on in this environment"
            value={!!form.watch("toggleOnList")}
            setValue={(value) => form.setValue("toggleOnList", value)}
          />
        </Flex>
      </Flex>
    </ModalStandard>
  );
}
