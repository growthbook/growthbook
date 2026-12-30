import { ReactNode } from "react";
import { Box, Flex, IconButton, Separator, Slider } from "@radix-ui/themes";
import { PiX } from "react-icons/pi";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import TruncatedText from "@/ui/TruncatedText";
import VariationLabel from "@/ui/VariationLabel";
import Frame from "@/ui/Frame";
import { parseNumberInput, RailDraft, toPercentInput } from "./powerFlowUtils";
import styles from "./PowerFlow.module.scss";

export const RAIL_WIDTH = "364px";
const FIELD_WIDTH = "76px";

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <Flex align="center" justify="between" gap="3">
      {typeof label === "string" ? (
        <Text color="text-high">{label}</Text>
      ) : (
        label
      )}
      <Flex align="center" gap="2" flexShrink="0">
        {children}
      </Flex>
    </Flex>
  );
}

function PercentField({
  label,
  value,
  onChange,
  onBlur,
  disabled,
  invalid = false,
  max,
}: {
  // Names the field for assistive tech; the visible name is the Row's.
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  disabled: boolean;
  invalid?: boolean;
  max?: number;
}) {
  return (
    <Box width={FIELD_WIDTH}>
      <TextField
        aria-label={label}
        type="number"
        min={0}
        max={max}
        step="any"
        value={value}
        disabled={disabled}
        invalid={invalid}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        append="%"
        inputClassName={styles.alignRight}
      />
    </Box>
  );
}

export default function PowerSettingsRail({
  calc,
  draft,
  setDraft,
  commit,
  disabled,
  invalidEffectSizes,
  coverageError,
  weightsError,
  invalidWeights,
  resetAll,
}: {
  calc: PowerCalculationInterface;
  draft: RailDraft;
  setDraft: (draft: RailDraft) => void;
  commit: (draft?: RailDraft) => void;
  disabled: boolean;
  invalidEffectSizes: string[];
  coverageError: string | null;
  weightsError: string | null;
  invalidWeights: number[];
  resetAll: (() => void) | null;
}) {
  const setWeights = (weights: string[], save = false) => {
    const next = { ...draft, weights };
    setDraft(next);
    if (save) commit(next);
  };
  const evenSplit = (count: number) =>
    Array.from({ length: count }, () => String(+(100 / count).toFixed(2)));

  const coverage = parseNumberInput(draft.coverage);

  return (
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between">
        <LabelWithHelp
          label={
            <Heading as="h3" size="xs" mb="0">
              Settings
            </Heading>
          }
          help="Changing these recalculates the result right away. Nothing here queries your warehouse or changes the experiment."
        />
        {disabled ? null : resetAll ? (
          <Link size="sm" onClick={resetAll}>
            Reset all
          </Link>
        ) : (
          <Text size="sm" color="text-disabled">
            Reset all
          </Text>
        )}
      </Flex>

      <Frame p="4" mb="0">
        <Flex direction="column" gap="3">
          <Heading as="h4" size="xs" mb="0">
            Expected Effect Size
          </Heading>
          {Object.entries(calc.metrics).map(([id, metric]) => (
            <Row
              key={id}
              label={<TruncatedText text={metric.name} color="text-high" />}
            >
              <PercentField
                label={`Expected effect size for ${metric.name}`}
                value={
                  draft.effectSizes[id] ?? toPercentInput(metric.effectSize)
                }
                disabled={disabled}
                invalid={invalidEffectSizes.includes(id)}
                onChange={(value) =>
                  setDraft({
                    ...draft,
                    effectSizes: { ...draft.effectSizes, [id]: value },
                  })
                }
                onBlur={() => commit()}
              />
            </Row>
          ))}
          {invalidEffectSizes.length ? (
            <HelperText status="error">
              Expected effect sizes must be greater than 0%.
            </HelperText>
          ) : null}
        </Flex>
      </Frame>

      <Frame p="4" mb="0">
        <Flex direction="column" gap="3">
          <Heading as="h4" size="xs" mb="0">
            Traffic Included
          </Heading>
          <Flex align="center" gap="3">
            <Box flexGrow="1">
              <Slider
                size="1"
                min={1}
                max={100}
                step={1}
                disabled={disabled}
                value={[Math.min(Math.max(coverage ?? 100, 1), 100)]}
                onValueChange={([v]) =>
                  setDraft({ ...draft, coverage: String(v) })
                }
                onValueCommit={([v]) =>
                  commit({ ...draft, coverage: String(v) })
                }
                aria-label="Traffic included"
              />
            </Box>
            <PercentField
              label="Traffic included"
              value={draft.coverage}
              disabled={disabled}
              invalid={!!coverageError}
              max={100}
              onChange={(value) => setDraft({ ...draft, coverage: value })}
              onBlur={() => commit()}
            />
          </Flex>
          {coverageError ? (
            <HelperText status="error">{coverageError}</HelperText>
          ) : null}

          <Separator size="4" my="1" />

          <Flex align="center" justify="between">
            <Heading as="h4" size="xs" mb="0">
              Variations
            </Heading>
            {!disabled ? (
              <Link
                size="sm"
                onClick={() =>
                  setWeights(evenSplit(draft.weights.length + 1), true)
                }
              >
                + Add variation
              </Link>
            ) : null}
          </Flex>
          {draft.weights.map((weight, i) => {
            const name = i === 0 ? "Control" : `Variation ${i}`;
            return (
              <Row key={i} label={<VariationLabel number={i} name={name} />}>
                {!disabled && draft.weights.length > 2 ? (
                  <IconButton
                    variant="ghost"
                    color="gray"
                    size="1"
                    aria-label={`Remove ${name}`}
                    onClick={() =>
                      setWeights(evenSplit(draft.weights.length - 1), true)
                    }
                  >
                    <PiX />
                  </IconButton>
                ) : null}
                <PercentField
                  label={`Traffic to ${name}`}
                  value={weight}
                  disabled={disabled}
                  invalid={invalidWeights.includes(i)}
                  max={100}
                  onChange={(value) =>
                    setWeights(
                      draft.weights.map((w, j) => (j === i ? value : w)),
                    )
                  }
                  onBlur={() => commit()}
                />
              </Row>
            );
          })}
          {weightsError ? (
            <HelperText status="error">{weightsError}</HelperText>
          ) : null}
        </Flex>
      </Frame>
    </Flex>
  );
}
