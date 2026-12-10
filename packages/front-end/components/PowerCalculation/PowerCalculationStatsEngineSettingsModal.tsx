import { useState } from "react";
import { DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER } from "shared/constants";
import {
  StatsEngineSettings,
  alphaToChanceToWinThreshold,
  chanceToWinThresholdToAlpha,
} from "shared/power";
import Collapsible from "react-collapsible";
import { PiCaretRightFill } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import useOrgSettings from "@/hooks/useOrgSettings";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import RadioGroup from "@/ui/RadioGroup";
import Field from "@/components/Forms/Field";
import useConfidenceLevels from "@/hooks/useConfidenceLevels";
import usePValueThreshold from "@/hooks/usePValueThreshold";

type StatsEngineWithSequential = "bayesian" | "frequentist" | "sequential";

export type StatsEngineSettingsWithAlpha = StatsEngineSettings & {
  alpha: number;
};

export function alphaToChanceToWinPercent(alpha: number): number {
  return parseFloat((100 * alphaToChanceToWinThreshold(alpha)).toFixed(6));
}

export function chanceToWinPercentToAlpha(chanceToWinPercent: number): number {
  return parseFloat(
    chanceToWinThresholdToAlpha(chanceToWinPercent / 100).toFixed(6),
  );
}

export type Props = {
  close: () => void;
  params: StatsEngineSettingsWithAlpha;
  onSubmit: (_: StatsEngineSettingsWithAlpha) => void;
};

export default function PowerCalculationStatsEngineSettingsModal({
  close,
  params,
  onSubmit,
}: Props) {
  const orgSettings = useOrgSettings();
  const pValueThresholdOrgDefault = usePValueThreshold(undefined);
  const { ciUpper: ciUpperOrgDefault } = useConfidenceLevels(undefined);
  const bayesianDefaultAlpha = chanceToWinThresholdToAlpha(ciUpperOrgDefault);

  const sequentialTestingTuningParameter =
    orgSettings.sequentialTestingTuningParameter ||
    DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER;
  const [currentParams, setCurrentParams] = useState(params);
  // separate state to handle undefined value better and for formatting
  const [pValueThreshold, setPValueThreshold] = useState<number | undefined>(
    params.alpha,
  );
  const [ciUpperPercent, setCiUpperPercent] = useState<number | undefined>(
    alphaToChanceToWinPercent(params.alpha),
  );

  const defaultAlphaFor = (type: StatsEngineSettings["type"]) =>
    type === "frequentist" ? pValueThresholdOrgDefault : bayesianDefaultAlpha;
  const currentEngine =
    currentParams.type === "bayesian"
      ? "bayesian"
      : currentParams.sequentialTesting
        ? "sequential"
        : "frequentist";

  return (
    <ModalStandard
      trackingEventModalType=""
      open
      size="lg"
      header="Choose Statistics Engine"
      close={close}
      cta="Update"
      submit={() => onSubmit(currentParams)}
    >
      <Flex direction="column" gap="4">
        <RadioGroup
          value={currentEngine}
          options={[
            {
              value: "bayesian",
              label: `Bayesian${
                orgSettings.statsEngine === "bayesian" ? " (Org default)" : ""
              }`,
            },
            {
              value: "frequentist",
              label: `Frequentist${
                orgSettings.statsEngine === "frequentist" &&
                !orgSettings.sequentialTestingEnabled
                  ? " (Org default)"
                  : ""
              }`,
            },
            {
              value: "sequential",
              label: `Frequentist, with Sequential Testing${
                orgSettings.statsEngine === "frequentist" &&
                orgSettings.sequentialTestingEnabled
                  ? " (Org default)"
                  : ""
              }`,
              description: `Sequential Testing enables safe peeking at results but makes confidence intervals wider.`,
            },
          ]}
          setValue={(type: StatsEngineWithSequential) => {
            const unsetThreshold =
              (type === "bayesian" && currentParams.type === "frequentist") ||
              (type !== "bayesian" && currentParams.type === "bayesian");
            // reset threshold if changing engine
            if (unsetThreshold) {
              setCiUpperPercent(undefined);
              setPValueThreshold(undefined);
            }
            setCurrentParams({
              type: type === "sequential" ? "frequentist" : type,
              sequentialTesting:
                type === "sequential"
                  ? sequentialTestingTuningParameter
                  : false,
              alpha: unsetThreshold
                ? defaultAlphaFor(type === "sequential" ? "frequentist" : type)
                : currentParams.alpha,
            });
          }}
        />
        <Collapsible
          trigger={
            <Flex
              align="center"
              gap="1"
              className="link-purple font-weight-bold"
            >
              <PiCaretRightFill className="chevron" />
              Advanced Settings
            </Flex>
          }
          transitionTime={100}
        >
          <Box mt="2" p="3" className="rounded bg-highlight">
            {currentParams.type === "frequentist" ? (
              <Field
                label="P-value threshold"
                type="number"
                step="0.001"
                max="0.5"
                min="0.001"
                containerStyle={{ marginBottom: 0 }}
                value={pValueThreshold?.toString() || ""}
                placeholder={pValueThresholdOrgDefault.toString()}
                onChange={(e) => {
                  const value =
                    e.target.value === ""
                      ? undefined
                      : parseFloat(e.target.value);
                  setPValueThreshold(value);
                  setCurrentParams({
                    ...currentParams,
                    alpha: value ?? defaultAlphaFor("frequentist"),
                  });
                }}
                helpText={
                  <>
                    ({pValueThresholdOrgDefault} is your organization default)
                  </>
                }
              />
            ) : null}
            {currentParams.type === "bayesian" ? (
              <Field
                label="Chance to win threshold"
                type="number"
                step="any"
                min="70"
                max="99.999999"
                append="%"
                containerStyle={{ marginBottom: 0 }}
                value={ciUpperPercent?.toString() || ""}
                placeholder={(100 * ciUpperOrgDefault).toString()}
                onChange={(e) => {
                  const value =
                    e.target.value === ""
                      ? undefined
                      : parseFloat(e.target.value);
                  setCiUpperPercent(value);
                  setCurrentParams({
                    ...currentParams,
                    alpha: value
                      ? chanceToWinPercentToAlpha(value)
                      : defaultAlphaFor("bayesian"),
                  });
                }}
                helpText={
                  <>({100 * ciUpperOrgDefault}% is your organization default)</>
                }
              />
            ) : null}
          </Box>
        </Collapsible>
      </Flex>
    </ModalStandard>
  );
}
