import React, { FC, ReactElement, useState } from "react";
import { DimensionSlicesInterface } from "shared/types/dimension";
import {
  DataSourceInterfaceWithParams,
  ExposureQuery,
} from "shared/types/datasource";
import {
  ExperimentSnapshotAnalysisSettings,
  ExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import useApi from "@/hooks/useApi";
import { getQueryStatus } from "@/components/Queries/RunQueriesButton";
import Modal from "@/ui/Modal";
import Button from "@/ui/Button";
import track, { trackSnapshot } from "@/services/track";
import RadioGroup from "@/ui/RadioGroup";
import {
  CustomDimensionMetadata,
  DimensionSlicesRunner,
} from "@/components/Settings/EditDataSource/DimensionMetadata/DimensionSlicesRunner";
import Callout from "@/ui/Callout";

type HealthTabOnboardingModalProps = {
  open: boolean;
  close: () => void;
  dataSource: DataSourceInterfaceWithParams;
  exposureQuery: ExposureQuery;
  healthTabOnboardingPurpose: HealthTabOnboardingPurpose;
  healthTabConfigParams: HealthTabConfigParams;
};

export type HealthTabConfigParams = {
  experiment: ExperimentInterfaceStringDates;
  phase: number;
  refreshOrganization: () => void;
  mutate: (opts?: { inPlace?: boolean }) => Promise<unknown>;
  setAnalysisSettings: (
    analysisSettings: ExperimentSnapshotAnalysisSettings | null,
  ) => void;
  setLoading: (loading: boolean) => void;
  resetResultsSettings: () => void;
};

export type HealthTabOnboardingPurpose = "setup" | "dimensions";
type RefreshTypes = "refresh" | "norefresh";

export const HealthTabOnboardingModal: FC<HealthTabOnboardingModalProps> = ({
  open,
  close,
  dataSource,
  exposureQuery,
  healthTabOnboardingPurpose,
  healthTabConfigParams,
}) => {
  const {
    experiment,
    phase,
    refreshOrganization,
    mutate,
    setAnalysisSettings,
    setLoading,
    resetResultsSettings,
  } = healthTabConfigParams;

  const { apiCall } = useAuth();
  const startingStep = healthTabOnboardingPurpose === "setup" ? 0 : 1;
  const [setupChoice, setSetupChoice] = useState<RefreshTypes>("refresh");
  const [step, setStep] = useState(startingStep);
  const [lastStep, setLastStep] = useState(startingStep);

  // track custom slices + priority locally
  const [customDimensionMetadata, setCustomDimensionMetadata] = useState<
    CustomDimensionMetadata[]
  >(
    exposureQuery.dimensions?.map((d, i) => {
      const existingMetadata = exposureQuery.dimensionMetadata?.find(
        (m) => m.dimension === d,
      );
      return {
        dimension: d,
        customSlicesArray: existingMetadata?.customSlices
          ? existingMetadata.specifiedSlices
          : undefined,
        priority: i + 1,
      };
    }) ?? [],
  );

  const source = "health-tab-onboarding";

  const metadataId = exposureQuery.dimensionSlicesId;
  const dataSourceId = dataSource.id;
  const exposureQueryId = exposureQuery.id;

  const [id, setId] = useState<string | null>(metadataId || null);
  const {
    data,
    error,
    mutate: mutateDimensionSlices,
  } = useApi<{
    dimensionSlices: DimensionSlicesInterface;
  }>(`/dimension-slices/${id}`);

  const setUpHealthTab = async () => {
    track("Set Up Health Tab", { source });
    await apiCall(`/organization`, {
      method: "PUT",
      body: JSON.stringify({
        settings: { runHealthTrafficQuery: true },
      }),
    });
    if (
      id &&
      data?.dimensionSlices?.results &&
      data.dimensionSlices.results.length > 0
    ) {
      const orderedDimensions = exposureQuery.dimensions.sort((a, b) => {
        const aMetadata = customDimensionMetadata.find(
          (m) => m.dimension === a,
        );
        const bMetadata = customDimensionMetadata.find(
          (m) => m.dimension === b,
        );
        // if missing metadata, put it at the end
        if (!aMetadata) return 1;
        if (!bMetadata) return -1;
        return aMetadata.priority - bMetadata.priority;
      });

      const updates: Partial<ExposureQuery> = {
        dimensionSlicesId: id,
        dimensions: orderedDimensions,
        dimensionMetadata: customDimensionMetadata.map((d) => ({
          dimension: d.dimension,
          specifiedSlices: d.customSlicesArray?.length
            ? d.customSlicesArray
            : (data.dimensionSlices.results
                .find((r) => r.dimension === d.dimension)
                ?.dimensionSlices.map((s) => s.name) ?? []),
        })),
      };
      await apiCall(
        `/datasource/${dataSource.id}/exposureQuery/${exposureQuery.id}`,
        {
          method: "PUT",
          body: JSON.stringify({ updates }),
        },
      );
    }
    if (setupChoice === "refresh") {
      setLoading(true);
      apiCall<{ snapshot: ExperimentSnapshotInterface }>(
        `/experiment/${experiment.id}/snapshot`,
        {
          method: "POST",
          body: JSON.stringify({
            phase,
          }),
        },
      )
        .then((res) => {
          trackSnapshot(
            "create",
            "HealthTabOnboarding",
            dataSource?.type || null,
            res.snapshot,
          );

          setAnalysisSettings(null);
          resetResultsSettings();
          // POSTing /snapshot creates a brand-new snapshot id; the
          // provider auto-upgrades the heavy fetch when status reports the
          // new successful id, so the default cheap mutate is sufficient.
          mutate();
        })
        .catch((e) => {
          console.error(e);
        });
    }
    close();
    refreshOrganization();
  };

  if (error) {
    return <Callout status="error">{error?.message}</Callout>;
  }
  const { status } = getQueryStatus(
    data?.dimensionSlices?.queries || [],
    data?.dimensionSlices?.error,
  );

  // exit modal
  if (step === -1) {
    return (
      <Modal.Root
        trackingEventModalType=""
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) close();
        }}
        size="md"
      >
        <Modal.Header>
          <Modal.Title>
            {`Exit without ${
              healthTabOnboardingPurpose === "setup"
                ? "Enabling Health Tab"
                : "Configuring Experiment Dimensions"
            }`}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {`${
            healthTabOnboardingPurpose === "setup"
              ? "The Health Tab will not be enabled"
              : "Experiment Dimensions will not be configured for the health tab"
          } until you complete setup.`}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => setStep(lastStep)}>
            Back
          </Button>
          <Button onClick={close}>Confirm</Button>
        </Modal.Footer>
      </Modal.Root>
    );
  }

  const saveDimensionsEnabled =
    id &&
    status === "succeeded" &&
    data?.dimensionSlices?.results &&
    data.dimensionSlices.results.length > 0;

  const showDimensionsPage = exposureQuery.dimensions.length > 0;

  const pages: {
    header: string;
    children: ReactElement;
    footerStart?: ReactElement;
    footerEnd: ReactElement;
  }[] = [
    // step 0
    {
      header: "Set up Health Tab",
      children: (
        <div>
          By enabling the health tab, one additional query will be run per
          experiment analysis to automatically provide data about traffic over
          time and dimension breakdowns.
        </div>
      ),
      footerEnd: (
        <Button onClick={() => setStep(showDimensionsPage ? 1 : 2)}>
          {"Next >"}
        </Button>
      ),
    },
    // step 1
    {
      header: "Configure Experiment Dimensions for Health Tab",
      children: (
        <Flex direction="column" gap="4">
          <div>
            Configure Experiment Dimension slices to pre-bin dimensions in the
            most common values. These dimensions will then display on your
            Health Tab for traffic and experiment balance checks.
          </div>
          <DimensionSlicesRunner
            exposureQueryId={exposureQueryId}
            datasourceId={dataSourceId}
            customDimensionMetadata={customDimensionMetadata}
            setCustomDimensionMetadata={setCustomDimensionMetadata}
            dimensionSlices={data?.dimensionSlices}
            mutateDimensionSlices={mutateDimensionSlices}
            setDimensionSlicesId={setId}
          />
        </Flex>
      ),
      footerEnd: (
        <>
          {healthTabOnboardingPurpose === "setup" ? (
            <Button variant="ghost" onClick={() => setStep(2)}>
              Skip
            </Button>
          ) : null}
          <Button disabled={!saveDimensionsEnabled} onClick={() => setStep(2)}>
            {"Next >"}
          </Button>
        </>
      ),
    },
    // step 2
    {
      header: "Set up Health Tab",
      children: (
        <Flex direction="column" gap="4">
          <div>
            Your Health Tab will display results when your data refreshes.
          </div>
          <RadioGroup
            value={setupChoice}
            setValue={(val: RefreshTypes) => setSetupChoice(val)}
            options={[
              {
                value: "refresh",
                label: "Refresh results upon setup completion",
              },
              {
                value: "norefresh",
                label: "Refresh data whenever you next update results",
              },
            ]}
          />
        </Flex>
      ),
      footerStart: (
        <Button
          variant="ghost"
          onClick={() => setStep(showDimensionsPage ? 1 : 0)}
        >
          {"< Back"}
        </Button>
      ),
      footerEnd: <Button onClick={setUpHealthTab}>Complete Setup</Button>,
    },
  ];

  const { header, children, footerStart, footerEnd } = pages[step];

  return (
    <Modal.Root
      trackingEventModalType=""
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) return;
        setLastStep(step);
        setStep(-1);
      }}
      size="lg"
      showCloseButton
    >
      <Modal.Header>
        <Modal.Title>{header}</Modal.Title>
      </Modal.Header>
      <Modal.Body>{children}</Modal.Body>
      <Modal.Footer justify={footerStart ? "between" : "end"}>
        {footerStart}
        <Flex gap="3" align="center">
          {footerEnd}
        </Flex>
      </Modal.Footer>
    </Modal.Root>
  );
};
