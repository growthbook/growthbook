import { FC } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPencilSimpleFill } from "react-icons/pi";
import { ExperimentQualityScoreResult } from "shared/enterprise";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import useExperimentQualityScore from "@/hooks/useExperimentQualityScore";
import {
  getScoreTier,
  formatAIScore,
} from "@/components/Experiment/Quality/qualityDisplay";
import { CheckMark } from "@/components/Experiment/Quality/QualityPanel";

const QualityScoreTooltipBody: FC<{ result: ExperimentQualityScoreResult }> = ({
  result,
}) => {
  return (
    <Flex direction="column" gap="1" py="1">
      <Text size="sm" weight="semibold">
        Experiment quality: {result.score}/100
        {result.pending ? " (AI checks pending)" : ""}
      </Text>
      {result.override && (
        <Text size="sm" color="text-mid">
          Overridden
          {result.override.userName ? ` by ${result.override.userName}` : ""}
          {result.computedScore !== null
            ? ` · Calculated ${result.computedScore}`
            : ""}
        </Text>
      )}
      {result.sections
        .filter((s) => s.enabled)
        .map((section) => (
          <Box key={section.key}>
            <Text size="sm" weight="semibold">
              {section.label}
              {section.applicable
                ? ` — ${Math.round(section.earnedPoints)}/${Math.round(section.possiblePoints)}`
                : " — not applicable"}
            </Text>
            {section.checks
              .filter((c) => c.applicable)
              .map((check) => (
                <Flex gap="2" align="start" key={check.key}>
                  <Box mt="1">
                    <CheckMark check={check} />
                  </Box>
                  <Box>
                    <Text size="sm">
                      {check.label}
                      {check.type === "ai" &&
                        check.score !== null &&
                        ` — ${formatAIScore(check.score)}`}
                    </Text>
                    {check.reason && (
                      <Text size="sm" color="text-mid" as="p" mb="0">
                        {check.reason}
                      </Text>
                    )}
                  </Box>
                </Flex>
              ))}
          </Box>
        ))}
    </Flex>
  );
};

const QualityScoreBadge: FC<{
  experiment: ExperimentInterfaceStringDates;
}> = ({ experiment }) => {
  const result = useExperimentQualityScore(experiment);

  const score = result?.score ?? null;
  if (!result || score === null) return null;

  return (
    <Tooltip content={<QualityScoreTooltipBody result={result} />}>
      {/* Focusable, so the breakdown is reachable by keyboard */}
      <span tabIndex={0}>
        <Badge
          color={getScoreTier(score)}
          variant="soft"
          radius="full"
          label={
            <Flex align="center" gap="1" display="inline-flex">
              <span>
                Quality: {score}
                {result.pending && !result.override ? "*" : ""}
              </span>
              {result.override && <PiPencilSimpleFill size={10} />}
            </Flex>
          }
        />
      </span>
    </Tooltip>
  );
};

export default QualityScoreBadge;
