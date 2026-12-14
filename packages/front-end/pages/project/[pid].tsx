import { BsThreeDotsVertical } from "react-icons/bs";
import { PiDetective } from "react-icons/pi";
import React, { FC, useEffect, useState } from "react";
import router from "next/router";
import { useForm } from "react-hook-form";
import isEqual from "lodash/isEqual";
import { ProjectInterface, ProjectSettings } from "shared/types/project";
import { projectSettingsValidator } from "shared/validators";
import { getScopedSettings } from "shared/settings";
import { DEFAULT_CONFIDENCE_LEVEL } from "shared/constants";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { ExperimentLaunchChecklistInterface } from "shared/types/experimentLaunchChecklist";
import { useDefinitions } from "@/services/DefinitionsContext";
import LoadingOverlay from "@/components/LoadingOverlay";
import RadixButton from "@/ui/Button";
import TempMessage from "@/components/TempMessage";
import ProjectModal from "@/components/Projects/ProjectModal";
import ProjectApprovalSettings from "@/components/Projects/ProjectApprovalSettings";
import ProjectAccessSettings from "@/components/Projects/ProjectAccessSettings";
import DeleteProjectModal from "@/components/Projects/DeleteProjectModal";
import ProjectTeams from "@/components/Projects/ProjectTeams";
import MemberList from "@/components/Settings/Team/MemberList";
import StatsEngineSelect from "@/components/Settings/forms/StatsEngineSelect";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Frame from "@/ui/Frame";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { capitalizeFirstLetter } from "@/services/utils";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/ui/DropdownMenu";
import PageHead from "@/components/Layout/PageHead";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import DeleteButton from "@/components/DeleteButton/DeleteButton";
import useApi from "@/hooks/useApi";
import ExperimentCheckListModal from "@/components/Settings/ExperimentCheckListModal";
import Metadata from "@/ui/Metadata";
import CopyableCode from "@/components/Settings/CopyableCode";
import ChanceToWinThresholdField from "@/components/GeneralSettings/ExperimentSettings/ChanceToWinThresholdField";
import PValueThresholdField from "@/components/GeneralSettings/ExperimentSettings/PValueThresholdField";
import Callout from "@/ui/Callout";
import ProjectDefaultDashboardSection from "@/components/Projects/ProjectDefaultDashboardSection";
import TruncatedText from "@/ui/TruncatedText";

// An ID row item, free to shrink: its value gives way, not its label.
const ID_ROW_ITEM: React.CSSProperties = { minWidth: 0 };

function emptyStringToUndefined(v: unknown): number | undefined {
  if (v === "" || v === null || v === undefined) return undefined;
  const num = Number(v);
  return Number.isNaN(num) ? undefined : num;
}

function hasChanges(value: ProjectSettings, existing: ProjectSettings) {
  if (!existing) return true;

  return !isEqual(value, existing);
}

const ProjectPage: FC = () => {
  const [editChecklistOpen, setEditChecklistOpen] = useState(false);
  const { hasCommercialFeature } = useUser();
  const { organization, refreshOrganization } = useUser();
  const { getProjectById, mutateDefinitions, ready, error } = useDefinitions();

  const { pid } = router.query as { pid: string };
  const p = getProjectById(pid);
  const settings = p?.settings;

  const { settings: parentSettings } = getScopedSettings({
    organization,
  });

  const { apiCall } = useAuth();

  const [modalOpen, setModalOpen] = useState<Partial<ProjectInterface> | null>(
    null,
  );
  const [saveMsg, setSaveMsg] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [originalValue, setOriginalValue] = useState<ProjectSettings>({});

  const permissionsUtil = usePermissionsUtil();
  const canEditSettings = permissionsUtil.canUpdateProject(pid);
  // Externally managed projects are deleted from their manager, not here.
  const canDelete =
    permissionsUtil.canDeleteProject(pid) && !p?.managedBy?.type;

  const form = useForm<ProjectSettings>({ mode: "onChange" });

  const { data, mutate } = useApi<{
    checklist: ExperimentLaunchChecklistInterface;
  }>(`/experiments/launch-checklist?projectId=${pid}`);

  const checklist = data?.checklist;

  // Keyed on the stored values, not the settings object: any definitions
  // refresh, like a default dashboard change, makes a new object, and
  // resetting then would drop unsaved edits.
  const storedSettings = JSON.stringify(settings ?? {});
  useEffect(() => {
    const stored: ProjectSettings = JSON.parse(storedSettings);
    // Every settings field, so one this Project hasn't set is cleared rather
    // than kept from the previous Project.
    const newVal: ProjectSettings = Object.fromEntries(
      Object.keys(projectSettingsValidator.shape).map((k) => [
        k,
        stored[k as keyof ProjectSettings],
      ]),
    );
    // The form shows confidence as a percentage.
    if (typeof newVal.confidenceLevel === "number") {
      newVal.confidenceLevel = newVal.confidenceLevel * 100;
    }
    form.reset(newVal);
    setOriginalValue(newVal);
  }, [form, storedSettings]);

  const isValid = form.formState.isValid;
  const ctaEnabled = hasChanges(form.getValues(), originalValue) && isValid;

  const saveSettings = form.handleSubmit(async (value) => {
    const payload: ProjectSettings = { ...value };
    if (typeof payload.confidenceLevel === "number") {
      payload.confidenceLevel = payload.confidenceLevel / 100;
    }
    await apiCall(`/projects/${pid}/settings`, {
      method: "PUT",
      body: JSON.stringify({
        settings: payload,
      }),
    });

    // show the user that the settings have saved:
    setSaveMsg(true);
    mutateDefinitions();
  });

  if (!canEditSettings) {
    return (
      <div className="container-fluid pagecontents">
        <Callout status="error">
          You do not have access to view this page.
        </Callout>
      </div>
    );
  }
  if (error) {
    return (
      <div className="container-fluid pagecontents">
        <Callout status="error">{error}</Callout>
      </div>
    );
  }
  if (!ready) {
    return <LoadingOverlay />;
  }
  if (!p) {
    return (
      <div className="container-fluid pagecontents">
        <Callout status="error">
          Project{" "}
          <Text as="span" size="inherit" mono>
            {pid}
          </Text>{" "}
          does not exist.
        </Callout>
      </div>
    );
  }

  return (
    <>
      {modalOpen && (
        <ProjectModal
          existing={modalOpen}
          close={() => setModalOpen(null)}
          onSuccess={() => mutateDefinitions()}
        />
      )}
      {deleteOpen && (
        <DeleteProjectModal
          project={p}
          close={() => setDeleteOpen(false)}
          onDeleted={async () => {
            await mutateDefinitions();
            router.push("/projects");
          }}
        />
      )}
      {editChecklistOpen && (
        <ExperimentCheckListModal
          close={() => setEditChecklistOpen(false)}
          projectParams={{ projectId: pid, projectName: p.name }}
        />
      )}
      <PageHead
        breadcrumb={[
          { display: "Projects", href: "/projects" },
          { display: p.name },
        ]}
      />
      <Box className="container-fluid contents pagecontents">
        {p.managedBy?.type ? (
          <Box mb="2">
            <Badge
              label={`Managed by ${capitalizeFirstLetter(p.managedBy.type)}`}
            />
          </Box>
        ) : null}
        <Flex align="center" justify="between" gap="3" width="100%">
          {/* Shrinks beside the actions menu, so a long name or ID is cut
              short rather than running off the page. */}
          <Flex align="start" direction="column" flexGrow="1" minWidth="0">
            <Flex align="center" gap="3" mb="2" maxWidth="100%">
              <Box minWidth="0">
                <Heading size="xl" as="h1">
                  <TruncatedText text={p.name} />
                </Heading>
              </Box>
              {p.restrictAccess ? (
                <Badge
                  color="amber"
                  radius="full"
                  label={
                    <>
                      <PiDetective size={14} /> Restricted access
                    </>
                  }
                />
              ) : null}
            </Flex>
            <Flex gapX="6" gapY="2" wrap="wrap" mb="4" maxWidth="100%">
              <Metadata
                label="ID"
                noWrapLabel
                value={<CopyableCode value={p.id} />}
                style={ID_ROW_ITEM}
              />
              {p.publicId && (
                <Metadata
                  label="Public ID (SDK payloads)"
                  noWrapLabel
                  value={<CopyableCode value={p.publicId} muted />}
                  style={ID_ROW_ITEM}
                />
              )}
            </Flex>
          </Flex>
          <DropdownMenu
            trigger={
              <IconButton
                variant="ghost"
                color="gray"
                radius="full"
                size="2"
                highContrast
                aria-label="Project actions"
              >
                <BsThreeDotsVertical size={18} />
              </IconButton>
            }
            menuPlacement="end"
            variant="soft"
          >
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => setModalOpen(p)}>
                Edit project settings
              </DropdownMenuItem>
              {canDelete && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    color="red"
                    onClick={() => setDeleteOpen(true)}
                  >
                    Delete project
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuGroup>
          </DropdownMenu>
        </Flex>
        {p.description ? (
          <Box>
            <Text>{p.description}</Text>
          </Box>
        ) : (
          <Box>
            <Link onClick={() => setModalOpen(p)}>Add a description</Link>
          </Box>
        )}

        <Box mt="4">
          <Tabs defaultValue="members" persistInURL>
            <TabsList>
              <TabsTrigger value="members">Roles & Permissions</TabsTrigger>
              <TabsTrigger value="approvals">Approvals</TabsTrigger>
              <TabsTrigger value="settings">Experiment Settings</TabsTrigger>
            </TabsList>
            <Box pt="4">
              <TabsContent value="settings">
                <Frame>
                  <Flex gap="4">
                    <Box width="220px" flexShrink="0">
                      <Heading as="h4" size="md">
                        Experiment Analysis
                      </Heading>
                    </Box>
                    <Flex align="start" direction="column" flexGrow="1">
                      <Box
                        className="form-group align-items-start"
                        width="100%"
                      >
                        <Heading as="h5" size="sm">
                          Stats Engine Settings
                        </Heading>
                        <Box mb="3">
                          Experiments use your organization settings by default.
                          Leave the fields blank to use the organization
                          default.
                        </Box>
                        <StatsEngineSelect
                          value={form.watch("statsEngine")}
                          onChange={(v) => {
                            form.setValue("statsEngine", v || undefined);
                          }}
                          parentSettings={parentSettings}
                        />

                        <Box mt="3">
                          <Tabs defaultValue="bayesian">
                            <TabsList>
                              <TabsTrigger value="bayesian">
                                Bayesian
                              </TabsTrigger>
                              <TabsTrigger value="frequentist">
                                Frequentist
                              </TabsTrigger>
                            </TabsList>
                            <TabsContent value="bayesian" forceMount>
                              <Box mt="4">
                                <h4 className="mb-4 text-purple">
                                  Bayesian Settings
                                </h4>
                                <div className="form-group mb-2 mr-2 form-inline">
                                  <ChanceToWinThresholdField
                                    form={form}
                                    name="confidenceLevel"
                                    value={form.watch("confidenceLevel")}
                                    defaultValue={
                                      (parentSettings.confidenceLevel.value ??
                                        DEFAULT_CONFIDENCE_LEVEL) * 100
                                    }
                                    helpTextAppend={
                                      <span className="ml-2">
                                        (
                                        {Number(
                                          (
                                            (parentSettings.confidenceLevel
                                              .value ??
                                              DEFAULT_CONFIDENCE_LEVEL) * 100
                                          ).toFixed(4),
                                        )}
                                        % is your organization default)
                                      </span>
                                    }
                                    rules={{
                                      setValueAs: emptyStringToUndefined,
                                    }}
                                  />
                                </div>
                              </Box>
                            </TabsContent>
                            <TabsContent value="frequentist" forceMount>
                              <Box mt="4">
                                <h4 className="mb-4 text-purple">
                                  Frequentist Settings
                                </h4>
                                <div className="form-group mb-2 mr-2 form-inline">
                                  <PValueThresholdField
                                    form={form}
                                    name="pValueThreshold"
                                    value={form.watch("pValueThreshold")}
                                    defaultValue={
                                      parentSettings.pValueThreshold.value ??
                                      0.05
                                    }
                                    helpTextAppend={
                                      <span className="ml-2">
                                        (
                                        {parentSettings.pValueThreshold.value ??
                                          0.05}{" "}
                                        is your organization default)
                                      </span>
                                    }
                                    rules={{
                                      setValueAs: emptyStringToUndefined,
                                    }}
                                  />
                                </div>
                              </Box>
                            </TabsContent>
                          </Tabs>
                        </Box>
                      </Box>
                    </Flex>
                  </Flex>
                </Frame>
                <Frame>
                  <Flex gap="4" mb="4">
                    <Box width="220px" flexShrink="0">
                      <Heading as="h4" size="md">
                        Experiment Settings
                      </Heading>
                    </Box>
                    <Flex align="start" direction="column" flexGrow="1">
                      <Box mb="3">
                        <Flex>
                          <PremiumTooltip
                            commercialFeature="custom-launch-checklist"
                            premiumText="Custom pre-launch checklists are available to Enterprise customers"
                          >
                            <Heading as="h5" size="sm">
                              Experiment Pre-Launch Checklist
                            </Heading>
                          </PremiumTooltip>
                        </Flex>
                        <p className="pt-2">
                          Configure required steps that need to be completed
                          before an experiment can be launched. By default,
                          experiments use your organization&apos;s default
                          Pre-Launch Checklist. However, you can create a custom
                          checklist for experiments in this project.
                        </p>
                        <RadixButton
                          variant="soft"
                          className="mr-2"
                          disabled={
                            !hasCommercialFeature("custom-launch-checklist")
                          }
                          onClick={async () => {
                            setEditChecklistOpen(true);
                          }}
                        >
                          {checklist?.id ? "Edit" : "Create"} Checklist
                        </RadixButton>
                        {checklist?.id ? (
                          <DeleteButton
                            displayName="Checklist"
                            text="Delete Checklist"
                            deleteMessage="Once deleted, all experiments in this project will revert to using your organization's default Pre-Launch Checklist."
                            onClick={async () => {
                              await apiCall(
                                `/experiments/launch-checklist/${checklist.id}`,
                                {
                                  method: "DELETE",
                                },
                              );
                              mutate();
                            }}
                          />
                        ) : null}
                      </Box>
                    </Flex>
                  </Flex>
                </Frame>
                <Flex
                  justify="end"
                  align="center"
                  gap="4"
                  // Clears the help launcher, which publishes its footprint (see
                  // PylonLoader, or legacy/InAppHelp in the old shell).
                  style={{
                    paddingRight: "var(--help-launcher-clearance, 0px)",
                  }}
                >
                  {saveError && <Callout status="error">{saveError}</Callout>}
                  {saveMsg && (
                    <TempMessage
                      close={() => {
                        setSaveMsg(false);
                      }}
                    >
                      Settings saved
                    </TempMessage>
                  )}
                  <RadixButton
                    size="lg"
                    disabled={!ctaEnabled}
                    onClick={saveSettings}
                    setError={setSaveError}
                  >
                    Save
                  </RadixButton>
                </Flex>
                {/* Below the Save row because it saves on change, not on Save. */}
                {/* Without the plan, the section stays while a default is
                    stored, so it can still be cleared. */}
                {(hasCommercialFeature("product-analytics-dashboards") ||
                  p?.defaultDashboardId) && (
                  <Box mt="5">
                    <ProjectDefaultDashboardSection
                      projectId={pid}
                      defaultDashboardId={p?.defaultDashboardId}
                      canChoose={hasCommercialFeature(
                        "product-analytics-dashboards",
                      )}
                    />
                  </Box>
                )}
              </TabsContent>
              <TabsContent value="approvals">
                <ProjectApprovalSettings project={pid} projectName={p.name} />
              </TabsContent>
              <TabsContent value="members">
                <ProjectAccessSettings project={p} />
                <ProjectTeams project={pid} />
                <MemberList
                  mutate={refreshOrganization}
                  project={pid}
                  // Scoped controls only — never the global role editor here
                  canEditRoles={false}
                  canEditProjectRoles={canEditSettings}
                  canDeleteMembers={false}
                  canInviteMembers={false}
                />
              </TabsContent>
            </Box>
          </Tabs>
        </Box>
      </Box>
    </>
  );
};

export default ProjectPage;
