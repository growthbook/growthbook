import { ReactNode } from "react";
import { Box, Flex, IconButton, Separator, Slider } from "@radix-ui/themes";
import { PiInfo, PiX } from "react-icons/pi";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import {
  formatNumber,
  formatPercent,
  parseNumberInput,
} from "./powerFlowUtils";

// What is being typed, as strings, so a half-typed number is not lost.
export type RailDraft = {
  effectSizes: Record<string, string>;
  coverage: string;
  weights: string[];
};

export const RAIL_WIDTH = "364px";
const FIELD_WIDTH = "76px";

function Card({ children }: { children: ReactNode }) {
  return (
    <Box
      p="4"
      style={{
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-4)",
      }}
    >
      <Flex direction="column" gap="3">
        {children}
      </Flex>
    </Box>
  );
}

// A setting on one line: its name on the left, its value on the right.
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Flex align="center" justify="between" gap="3">
      <Text color="text-high">{label}</Text>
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
}: {
  // Names the field for assistive tech; the visible name is the Row's.
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  disabled: boolean;
}) {
  return (
    <Box width={FIELD_WIDTH}>
      <TextField
        aria-label={label}
        type="number"
        min={0}
        step="any"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        append="%"
        style={{ textAlign: "right" }}
      />
    </Box>
  );
}

// The settings that can change without a new query. Each field saves when
// focus leaves it; the result beside it updates as you type.
export default function PowerSettingsRail({
  calc,
  draft,
  setDraft,
  commit,
  disabled,
  weightsError,
  resetAll,
}: {
  calc: PowerCalculationInterface;
  draft: RailDraft;
  setDraft: (draft: RailDraft) => void;
  // Saves the draft, or the one passed in when a change saves at once.
  commit: (draft?: RailDraft) => void;
  disabled: boolean;
  weightsError: string | null;
  // Puts traffic and variations back to the experiment's; null when they match.
  resetAll: (() => void) | null;
}) {
  const setWeights = (weights: string[], save = false) => {
    const next = { ...draft, weights };
    setDraft(next);
    if (save) commit(next);
  };
  // An added or removed variation re-splits traffic evenly.
  const evenSplit = (count: number) =>
    Array.from({ length: count }, () => String(+(100 / count).toFixed(2)));

  const coverage = parseNumberInput(draft.coverage);
  const isBayesian = calc.statsEngineSettings.type === "bayesian";

  return (
    <Flex direction="column" gap="3">
      <Flex align="center" justify="between">
        <Flex align="center" gap="1">
          <Heading as="h3" size="xs" mb="0">
            Settings
          </Heading>
          <Tooltip content="Changing these recalculates the result right away. Nothing here queries your warehouse or changes the experiment.">
            <Flex style={{ color: "var(--color-text-mid)" }}>
              <PiInfo />
            </Flex>
          </Tooltip>
        </Flex>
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

      <Card>
        <Text weight="semibold" color="text-high">
          Expected effect size
        </Text>
        {Object.entries(calc.metrics).map(([id, metric]) => (
          <Row key={id} label={metric.name}>
            <PercentField
              label={`Expected effect size for ${metric.name}`}
              value={draft.effectSizes[id] ?? ""}
              disabled={disabled}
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
      </Card>

      <Card>
        <Text weight="semibold" color="text-high">
          Traffic included
        </Text>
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
              onValueCommit={([v]) => commit({ ...draft, coverage: String(v) })}
              aria-label="Traffic included"
            />
          </Box>
          <PercentField
            label="Traffic included"
            value={draft.coverage}
            disabled={disabled}
            onChange={(value) => setDraft({ ...draft, coverage: value })}
            onBlur={() => commit()}
          />
        </Flex>

        <Separator size="4" my="1" />

        <Flex align="center" justify="between">
          <Text weight="semibold" color="text-high">
            Variations
          </Text>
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
            <Row key={i} label={name}>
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
                onChange={(value) =>
                  setWeights(draft.weights.map((w, j) => (j === i ? value : w)))
                }
                onBlur={() => commit()}
              />
            </Row>
          );
        })}
        {weightsError ? (
          <HelperText status="warning">{weightsError}</HelperText>
        ) : null}
      </Card>

      <Card>
        <Text weight="semibold" color="text-high">
          Statistics
        </Text>
        <Row label="Engine">
          <Text color="text-high">
            {isBayesian ? "Bayesian" : "Frequentist"}
          </Text>
        </Row>
        <Row
          label={isBayesian ? "Chance to win threshold" : "P-value threshold"}
        >
          <Text color="text-high">
            {isBayesian
              ? formatPercent(1 - calc.alpha)
              : formatNumber(calc.alpha)}
          </Text>
        </Row>
        {calc.statsEngineSettings.sequentialTesting ? (
          <Row label="Sequential testing">
            <Text color="text-high">On</Text>
          </Row>
        ) : null}
        <Text size="sm" color="text-low">
          Inherited from the experiment&apos;s settings.
        </Text>
      </Card>
    </Flex>
  );
}
