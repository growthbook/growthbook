import { Box, Flex } from "@radix-ui/themes";
import { PiX } from "react-icons/pi";
import { PowerCalculationInterface } from "shared/types/power-calculation";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import { getStatisticsLabel } from "./powerFlowUtils";

// What is being typed, as strings, so a half-typed number is not lost.
export type RailDraft = {
  effectSizes: Record<string, string>;
  coverage: string;
  weights: string[];
};

function PercentField({
  label,
  value,
  onChange,
  onBlur,
  disabled,
  ariaLabel,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  disabled: boolean;
  ariaLabel?: string;
}) {
  return (
    <TextField
      label={label}
      aria-label={ariaLabel}
      type="number"
      min={0}
      step="any"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      append="%"
    />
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
}: {
  calc: PowerCalculationInterface;
  draft: RailDraft;
  setDraft: (draft: RailDraft) => void;
  // Saves the draft, or the one passed in when a change saves at once.
  commit: (draft?: RailDraft) => void;
  disabled: boolean;
  weightsError: string | null;
}) {
  const setWeights = (weights: string[], save = false) => {
    const next = { ...draft, weights };
    setDraft(next);
    if (save) commit(next);
  };
  // An added or removed variation re-splits traffic evenly.
  const evenSplit = (count: number) =>
    Array.from({ length: count }, () => String(+(100 / count).toFixed(2)));

  return (
    <Flex direction="column" gap="5">
      <Box>
        <Text as="div" weight="semibold" mb="2">
          Expected effect size
        </Text>
        <Flex direction="column" gap="3">
          {Object.entries(calc.metrics).map(([id, metric]) => (
            <PercentField
              key={id}
              label={metric.name}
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
          ))}
        </Flex>
      </Box>

      <PercentField
        label="Traffic included"
        value={draft.coverage}
        disabled={disabled}
        onChange={(coverage) => setDraft({ ...draft, coverage })}
        onBlur={() => commit()}
      />

      <Box>
        <Text as="div" weight="semibold" mb="2">
          Variations
        </Text>
        <Flex direction="column" gap="2">
          {draft.weights.map((weight, i) => (
            <Flex key={i} align="center" gap="2">
              <Box flexGrow="1">
                <PercentField
                  ariaLabel={i === 0 ? "Control" : `Variation ${i}`}
                  value={weight}
                  disabled={disabled}
                  onChange={(value) =>
                    setWeights(
                      draft.weights.map((w, j) => (j === i ? value : w)),
                    )
                  }
                  onBlur={() => commit()}
                />
              </Box>
              <Box width="90px">
                <Text color="text-mid">
                  {i === 0 ? "Control" : `Variation ${i}`}
                </Text>
              </Box>
              {!disabled && draft.weights.length > 2 ? (
                <Button
                  variant="ghost"
                  color="gray"
                  size="sm"
                  onClick={() =>
                    setWeights(evenSplit(draft.weights.length - 1), true)
                  }
                >
                  <PiX aria-label="Remove variation" />
                </Button>
              ) : null}
            </Flex>
          ))}
        </Flex>
        {weightsError ? (
          <HelperText status="warning" mt="2">
            {weightsError}
          </HelperText>
        ) : null}
        {!disabled ? (
          <Box mt="2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setWeights(evenSplit(draft.weights.length + 1), true)
              }
            >
              Add variation
            </Button>
          </Box>
        ) : null}
      </Box>

      <Box>
        <Text as="div" weight="semibold" mb="1">
          Statistics
        </Text>
        <Text as="div" color="text-high">
          {getStatisticsLabel(calc)}
        </Text>
        <Text as="div" color="text-mid" size="sm" mt="1">
          Inherited from the experiment&apos;s settings.
        </Text>
      </Box>
    </Flex>
  );
}
