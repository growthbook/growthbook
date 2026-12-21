import { ExperimentSnapshotReportInterface } from "shared/types/report";
import React, { useEffect, useRef, useState } from "react";
import { PiLink, PiCheck } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { date } from "shared/dates";
import { getAllMetricIdsFromExperiment } from "shared/experiments";
import { getSnapshotAnalysis } from "shared/util";
import { ExperimentSnapshotInterface } from "shared/types/experiment-snapshot";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { useForm } from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { useDefinitions } from "@/services/DefinitionsContext";
import Button from "@/ui/Button";
import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useAuth } from "@/services/auth";
import LinkButton from "@/ui/LinkButton";
import SplitButton from "@/ui/SplitButton";
import HelperText from "@/ui/HelperText";
import Markdown from "@/components/Markdown/Markdown";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Tooltip from "@/components/Tooltip/Tooltip";
import SelectField from "@/components/Forms/SelectField";
import LoadingSpinner from "@/components/LoadingSpinner";
import Callout from "@/ui/Callout";
import useStackedTitleBar from "@/hooks/useStackedTitleBar";
import ReportResultMoreMenu from "@/components/Report/ReportResultMoreMenu";
import Field from "@/components/Forms/Field";
import MarkdownInput from "@/components/Markdown/MarkdownInput";
import Link from "@/ui/Link";
import ConditionalWrapper from "@/components/ConditionalWrapper";
import track from "@/services/track";
import Owner from "@/components/Avatar/Owner";
import Metadata from "@/ui/Metadata";
import Heading from "@/ui/Heading";
import ShareStatusBadge from "@/components/Report/ShareStatusBadge";
import { useUser } from "@/services/UserContext";

type ShareLevel = "public" | "organization" | "private";
type EditLevel = "organization" | "private";
const SAVE_SETTING_TIMEOUT_MS = 3000;

export default function ReportMetaInfo({
  report,
  snapshot,
  experiment,
  datasource,
  mutate,
  isOwner,
  isAdmin,
  canEdit,
  canDelete,
  canDuplicate,
  showEditControls,
  showPrivateLink,
  isPublic,
}: {
  report: ExperimentSnapshotReportInterface;
  snapshot?: ExperimentSnapshotInterface;
  experiment?: Partial<ExperimentInterfaceStringDates>;
  datasource?: DataSourceInterfaceWithParams;
  mutate?: () => Promise<unknown> | unknown;
  isOwner?: boolean;
  isAdmin?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  canDuplicate?: boolean;
  showEditControls?: boolean;
  showPrivateLink?: boolean;
  isPublic?: boolean;
}) {
  const HOST = globalThis?.window?.location?.origin;
  const shareableLink = report.uid
    ? `${HOST}/public/r/${report.uid}`
    : `${HOST}/report/${report.id}`;

  const { apiCall } = useAuth();
  const { settings, organization } = useUser();
  // Viewers of another org's public report shouldn't get their own org's setting.
  const publicSharingDisabled =
    organization.id === report.organization && !!settings?.disablePublicSharing;

  const { performCopy, copySuccess } = useCopyToClipboard({
    timeout: 800,
  });

  const [generalModalOpen, setGeneralModalOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);

  const [shareLevel, setShareLevel] = useState<ShareLevel>(
    report.shareLevel || "organization",
  );
  const [saveShareLevelStatus, setSaveShareLevelStatus] = useState<
    null | "loading" | "success" | "fail"
  >(null);
  const saveShareLevelTimeout = useRef<number | undefined>();

  const [editLevel, setEditLevel] = useState<EditLevel>(
    report.editLevel || "organization",
  );
  const [saveEditLevelStatus, setSaveEditLevelStatus] = useState<
    null | "loading" | "success" | "fail"
  >(null);
  const saveEditLevelTimeout = useRef<number | undefined>();

  const generalForm = useForm<Partial<ExperimentSnapshotReportInterface>>({
    defaultValues: {
      title: report.title ?? "",
      description: report.description ?? "",
    },
  });

  // Report/snapshot info for dropdown menu controls
  const variations = report.experimentMetadata.variations.map(
    (variation, i) => ({
      id: variation.id,
      index: i,
      name: variation.name,
      weight:
        report.experimentMetadata.phases?.[snapshot?.phase || 0]
          ?.variationWeights?.[i] ||
        1 / (report.experimentMetadata?.variations?.length || 2),
    }),
  );
  const analysis = snapshot
    ? (getSnapshotAnalysis(snapshot) ?? undefined)
    : undefined;
  const hasData = (analysis?.results?.[0]?.variations?.length ?? 0) > 0;

  useEffect(() => {
    if (!(isAdmin || isOwner)) return;

    if (report.shareLevel !== shareLevel) {
      setSaveShareLevelStatus("loading");
      window.clearTimeout(saveShareLevelTimeout.current);
      apiCall<{
        updatedReport: ExperimentSnapshotReportInterface;
      }>(`/report/${report.id}`, {
        method: "PUT",
        body: JSON.stringify({ shareLevel }),
      })
        .then(() => {
          mutate?.();
          setSaveShareLevelStatus("success");
          saveShareLevelTimeout.current = window.setTimeout(
            () => setSaveShareLevelStatus(null),
            SAVE_SETTING_TIMEOUT_MS,
          );
        })
        .catch(() => {
          setSaveShareLevelStatus("fail");
          saveShareLevelTimeout.current = window.setTimeout(
            () => setSaveShareLevelStatus(null),
            SAVE_SETTING_TIMEOUT_MS,
          );
        });
      track("Experiment Report: Set Share Level", {
        source: showEditControls ? "private report" : "public report",
        type: shareLevel,
      });
    }
  }, [
    report.id,
    report.shareLevel,
    shareLevel,
    mutate,
    setSaveShareLevelStatus,
    apiCall,
    showEditControls,
    isAdmin,
    isOwner,
  ]);

  useEffect(() => {
    if (!(isAdmin || isOwner)) return;

    if (report.editLevel !== editLevel) {
      setSaveEditLevelStatus("loading");
      window.clearTimeout(saveEditLevelTimeout.current);
      apiCall<{
        updatedReport: ExperimentSnapshotReportInterface;
      }>(`/report/${report.id}`, {
        method: "PUT",
        body: JSON.stringify({ editLevel }),
      })
        .then(() => {
          mutate?.();
          setSaveEditLevelStatus("success");
          saveEditLevelTimeout.current = window.setTimeout(
            () => setSaveEditLevelStatus(null),
            1500,
          );
        })
        .catch(() => {
          setSaveEditLevelStatus("fail");
          saveEditLevelTimeout.current = window.setTimeout(
            () => setSaveEditLevelStatus(null),
            1500,
          );
        });
      track("Experiment Report: Set Edit Level", {
        source: showEditControls ? "private report" : "public report",
        type: editLevel,
      });
    }
  }, [
    report.id,
    report.editLevel,
    editLevel,
    mutate,
    setSaveEditLevelStatus,
    apiCall,
    showEditControls,
    isAdmin,
    isOwner,
  ]);

  const shareLinkButton =
    report.shareLevel !== "public" ||
    publicSharingDisabled ? null : copySuccess ? (
      <Button style={{ width: 130 }} icon={<PiCheck />}>
        Link copied
      </Button>
    ) : (
      <Button
        icon={<PiLink />}
        onClick={() => {
          if (!copySuccess) performCopy(shareableLink);
          setTimeout(() => setShareModalOpen(false), 810);
          track("Experiment Report: Click Copy Link", {
            source: showEditControls ? "private report" : "public report",
            type: shareLevel,
            action: "normal button",
          });
        }}
        style={{ width: 130 }}
      >
        Copy Link
      </Button>
    );

  const shareLinkButtonTiny =
    copySuccess && !shareModalOpen ? (
      <Button>
        <Tooltip
          state={true}
          body="Link copied"
          style={{ pointerEvents: "none" }}
          tipMinWidth="80"
        >
          <PiCheck />
        </Tooltip>
      </Button>
    ) : (
      <Button
        onClick={() => {
          performCopy(shareableLink);
          track("Experiment Report: Click Share URL", {
            source: showEditControls ? "private report" : "public report",
            type: shareLevel,
            action: "small button",
          });
        }}
      >
        <PiLink />
      </Button>
    );

  const titleBarRef = useStackedTitleBar();
  const isBandit = experiment?.type === "multi-armed-bandit";
  const isHoldout = experiment?.type === "holdout";

  const { metricGroups } = useDefinitions();

  return (
    <>
      <Box mb="4">
        {/* As a details page's title: the buttons beside the name while they
            fit, then a full-width row under it, with the menu at the top
            right (.details-title-bar in global.scss). */}
        <Flex
          align="start"
          gap="4"
          className="details-title-bar"
          ref={titleBarRef}
        >
          <Flex
            align="start"
            justify="between"
            gapX="5"
            gapY={{ initial: "3", sm: "2" }}
            flexGrow="1"
            minWidth="0"
            className="details-title-row"
          >
            <Flex
              align="center"
              minHeight="var(--space-6)"
              flexGrow="1"
              minWidth="0"
              className="details-title"
            >
              <Heading
                as="h1"
                size="xl"
                weight="semibold"
                color="text-high"
                overflowWrap="anywhere"
                mb="0"
              >
                {report.title}
                {showEditControls && (
                  <div
                    className="d-inline-block ml-2 position-relative"
                    style={{ top: -2 }}
                  >
                    <ShareStatusBadge
                      shareLevel={report.shareLevel}
                      editLevel={report.editLevel}
                      isOwner={isOwner}
                    />
                  </div>
                )}
              </Heading>
            </Flex>
            {showPrivateLink || shareLinkButton || showEditControls ? (
              <Flex
                align="center"
                gap="3"
                flexShrink="0"
                className="details-title-buttons phone-full-width-buttons"
                // Into the menu button's padding, as on other details pages.
                style={showEditControls ? { marginRight: -9 } : undefined}
              >
                {showPrivateLink && (
                  <LinkButton variant="outline" href={`/report/${report.id}`}>
                    Edit Report
                  </LinkButton>
                )}
                {showEditControls ? (
                  <>
                    {shareLevel === "public" && !publicSharingDisabled ? (
                      <SplitButton menu={shareLinkButtonTiny}>
                        <Button onClick={() => setShareModalOpen(true)}>
                          Share...
                        </Button>
                      </SplitButton>
                    ) : (
                      <Button onClick={() => setShareModalOpen(true)}>
                        Share...
                      </Button>
                    )}
                  </>
                ) : (
                  shareLinkButton
                )}
              </Flex>
            ) : null}
          </Flex>
          {showEditControls ? (
            <Flex
              align="center"
              height="var(--space-6)"
              flexShrink="0"
              className="details-title-menu"
            >
              <ReportResultMoreMenu
                report={report}
                hasData={hasData}
                supportsNotebooks={!!datasource?.settings?.notebookRunQuery}
                notebookUrl={`/report/${report.id}/notebook`}
                notebookFilename={report.title}
                queries={snapshot?.queries}
                queryError={snapshot?.error}
                results={analysis?.results}
                variations={variations}
                metrics={
                  snapshot?.settings
                    ? getAllMetricIdsFromExperiment(
                        snapshot.settings,
                        false,
                        metricGroups,
                      )
                    : undefined
                }
                trackingKey={report.title}
                dimension={snapshot?.dimension ?? undefined}
                setNameModalOpen={canEdit ? setGeneralModalOpen : undefined}
                canDelete={canDelete}
                canDuplicate={canDuplicate}
              />
            </Flex>
          ) : null}
        </Flex>

        <Flex gapX="5" gapY="2" wrap="wrap" mt="3">
          {showEditControls && (
            <Metadata
              label="Report by"
              value={
                <Owner ownerId={report.userId} gap="1" textColor="text-mid" />
              }
            />
          )}
          <Metadata label="Report created" value={date(report.dateCreated)} />
          <Metadata
            label={isBandit ? `Bandit` : isHoldout ? `Holdout` : `Experiment`}
            value={
              <ConditionalWrapper
                condition={
                  !!experiment?.id &&
                  (!isHoldout ? true : !!experiment?.holdoutId) &&
                  (!!showPrivateLink || !!showEditControls)
                }
                wrapper={
                  <Link
                    href={
                      !isHoldout
                        ? experiment?.id
                          ? `/${isBandit ? `bandit` : `experiment`}/${
                              experiment.id
                            }`
                          : undefined
                        : experiment.holdoutId
                          ? `/holdout/${experiment.holdoutId}`
                          : undefined
                    }
                  />
                }
              >
                {experiment?.name || experiment?.id || "(unknown experiment)"}
              </ConditionalWrapper>
            }
          />
        </Flex>
      </Box>

      <div className="mb-4">
        <Markdown isPublic={isPublic} shareUid={report.uid} shareType="report">
          {report.description}
        </Markdown>
      </div>

      {generalModalOpen && (
        <ModalStandard
          size="lg"
          open={true}
          trackingEventModalType="report-edit-name-description"
          close={() => {
            generalForm.reset();
            setGeneralModalOpen(false);
          }}
          submit={validatedSubmit(generalForm, async (value) => {
            if (!canEdit) return;

            const { updatedReport } = await apiCall<{
              updatedReport: ExperimentSnapshotReportInterface;
            }>(`/report/${report.id}`, {
              method: "PUT",
              body: JSON.stringify(value),
            });
            if (updatedReport) {
              generalForm.reset({
                title: updatedReport.title ?? "",
                description: updatedReport.description ?? "",
              });
            }
            mutate?.();
          })}
          header={`Edit "${report.title}"`}
        >
          <Flex direction="column" gap="4">
            <Field
              label="Report Name"
              {...generalForm.register("title")}
              containerStyle={{ marginBottom: 0 }}
            />
            <Box>
              <label>Description</label>
              <MarkdownInput
                value={generalForm.watch("description") || ""}
                setValue={(v) => generalForm.setValue("description", v)}
              />
            </Box>
          </Flex>
        </ModalStandard>
      )}

      {shareModalOpen && (
        <ModalStandard
          open={true}
          trackingEventModalType="share-report-settings"
          close={() => setShareModalOpen(false)}
          closeCta="Close"
          header={`Share "${report.title}"`}
          secondaryAction={shareLinkButton}
        >
          <Flex direction="column" gap="4">
            {shareLevel === "organization" ? (
              <Callout status="info" size="sm">
                This report is discoverable within your organization.
              </Callout>
            ) : shareLevel === "public" ? (
              <Callout status="warning" size="sm">
                {publicSharingDisabled
                  ? `Public sharing is turned off for your organization, so this link doesn't work right now. It will work again if sharing is turned back on. ${
                      isOwner || isAdmin
                        ? 'To revoke it, set View access to "Only organization members" or "Only me".'
                        : "Ask the report owner or an admin to revoke it."
                    }`
                  : "Anyone with the link can view this report, even those outside your organization."}
              </Callout>
            ) : shareLevel === "private" ? (
              <Callout status="info" size="sm">
                This report is currently unlisted
                {editLevel === "private" ? " — only you can view or edit" : ""}.
              </Callout>
            ) : null}

            <Flex direction="column" gap="2">
              <SelectField
                label="View access"
                value={shareLevel}
                onChange={(v: ShareLevel) => setShareLevel(v)}
                containerStyle={{ marginBottom: 0 }}
                sort={false}
                disabled={!isOwner && !isAdmin}
                options={[
                  { value: "private", label: "Only me" },
                  { value: "organization", label: "Only organization members" },
                  // Kept for an already-public report so it can be switched off.
                  ...(publicSharingDisabled && report.shareLevel !== "public"
                    ? []
                    : [{ value: "public", label: "Anyone with the link" }]),
                ]}
              />
              {saveShareLevelStatus === "loading" ? (
                <LoadingSpinner />
              ) : saveShareLevelStatus === "success" ? (
                <HelperText status="success" size="sm">
                  Sharing status has been updated
                </HelperText>
              ) : saveShareLevelStatus === "fail" ? (
                <HelperText status="error" size="sm">
                  Unable to update sharing status
                </HelperText>
              ) : null}
            </Flex>

            <Flex direction="column" gap="2">
              <SelectField
                label="Edit access"
                value={editLevel}
                onChange={(v: EditLevel) => setEditLevel(v)}
                containerStyle={{ marginBottom: 0 }}
                sort={false}
                disabled={!isOwner && !isAdmin}
                options={[
                  {
                    value: "organization",
                    label: "Any organization members with editing permissions",
                  },
                  { value: "private", label: "Only me" },
                ]}
              />
              {saveEditLevelStatus === "loading" ? (
                <LoadingSpinner />
              ) : saveEditLevelStatus === "success" ? (
                <HelperText status="success" size="sm">
                  Editing status has been updated
                </HelperText>
              ) : saveEditLevelStatus === "fail" ? (
                <HelperText status="error" size="sm">
                  Unable to update editing status
                </HelperText>
              ) : null}
            </Flex>
          </Flex>
        </ModalStandard>
      )}
    </>
  );
}
