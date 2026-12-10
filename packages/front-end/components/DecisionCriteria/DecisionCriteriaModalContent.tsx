import { FC, ReactNode } from "react";
import { Box, Flex, IconButton, Separator, Text } from "@radix-ui/themes";
import { FaPlusCircle } from "react-icons/fa";
import {
  PiArrowDown,
  PiArrowUp,
  PiCheck,
  PiEye,
  PiMinusCircle,
  PiTrash,
} from "react-icons/pi";
import { Select, SelectItem } from "@/ui/Select";
import Field from "@/components/Forms/Field";
import Metadata from "@/ui/Metadata";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import UIText from "@/ui/Text";
import { EmptyValue } from "@/components/DetailsPanelFields";
import { useDecisionCriteriaForm } from "@/hooks/useDecisionCriteriaForm";

// One width for every row's label, so each row's field starts in line.
const LABEL_WIDTH = "80px";

// Match options
const MATCH_OPTIONS = [
  { value: "all", label: "All" },
  { value: "any", label: "Any" },
  { value: "none", label: "No" },
];

// Metrics options
const METRICS_OPTIONS = [
  { value: "goals", label: "Goals" },
  { value: "guardrails", label: "Guardrails" },
];

// Direction options for goals
const GOAL_DIRECTION_OPTIONS: {
  value: "statsigWinner" | "statsigLoser";
  label: string;
  color: "green" | "red";
  icon: React.ReactNode;
}[] = [
  {
    value: "statsigWinner",
    label: "Stat Sig Good",
    color: "green",
    icon: <PiArrowUp color="green" />,
  },
  {
    value: "statsigLoser",
    label: "Stat Sig Bad",
    color: "red",
    icon: <PiArrowDown color="red" />,
  },
];

// Direction options for guardrails
const GUARDRAIL_DIRECTION_OPTIONS: {
  value: "statsigLoser";
  label: string;
  color: "red";
  icon: React.ReactNode;
}[] = [
  {
    value: "statsigLoser",
    label: "Stat Sig Bad",
    color: "red",
    icon: <PiArrowDown color="red" />,
  },
];

// Action options
const ACTION_OPTIONS: {
  value: "ship" | "rollback" | "review";
  label: string;
  color: "green" | "red" | "amber";
  icon: React.ReactNode;
}[] = [
  {
    value: "ship",
    label: "Ship",
    color: "green",
    icon: <PiCheck color="green" />,
  },
  {
    value: "rollback",
    label: "Rollback",
    color: "red",
    icon: <PiMinusCircle color="red" />,
  },
  {
    value: "review",
    label: "Review",
    color: "amber",
    icon: <PiEye color="amber" />,
  },
];

interface DecisionCriteriaModalContentProps {
  decisionCriteriaFormProps: ReturnType<typeof useDecisionCriteriaForm>;
  editable?: boolean;
  // Read-only, off where the page already shows them.
  showNameAndDescription?: boolean;
}

// An outcome with its icon, kept on one line.
function Outcome({
  option,
}: {
  option: { label: string; color: "green" | "red" | "amber"; icon: ReactNode };
}) {
  return (
    <Flex
      as="span"
      display="inline-flex"
      align="center"
      gap="1"
      style={{ verticalAlign: "bottom" }}
    >
      {option.icon}
      <Text color={option.color}>{option.label}</Text>
    </Flex>
  );
}

const lower = (
  options: { value: string; label: string }[],
  value: string,
): string =>
  options.find((o) => o.value === value)?.label.toLowerCase() ?? value;

// The criteria as sentences, for those who can't change them.
function ReadOnlyCriteria({
  form,
  showNameAndDescription,
}: {
  form: ReturnType<typeof useDecisionCriteriaForm>["form"];
  showNameAndDescription: boolean;
}) {
  const action = (value: string) =>
    ACTION_OPTIONS.find((o) => o.value === value);
  const defaultAction = action(form.watch("defaultAction"));
  return (
    <Flex direction="column" gap="3">
      {showNameAndDescription ? (
        <>
          <Metadata stacked label="Name" value={form.watch("name")} />
          <Metadata
            stacked
            label="Description"
            value={form.watch("description") || <EmptyValue />}
          />
        </>
      ) : null}
      <Flex direction="column" gap="1">
        <Heading as="h4" size="xs">
          Rules
        </Heading>
        <UIText size="md">
          Rules are evaluated in order. If a rule matches, an action is
          recommended and no further rules are evaluated.
        </UIText>
      </Flex>
      {form.watch("rules").map((rule, ruleIndex) => {
        const then = action(rule.action);
        return (
          <Frame key={rule.key} mb="0" p="3">
            <Flex direction="column" gap="1">
              <Heading as="h5" size="xs">
                Rule {ruleIndex + 1}
              </Heading>
              {rule.conditions.map((condition, conditionIndex) => {
                const direction = GOAL_DIRECTION_OPTIONS.find(
                  (o) => o.value === condition.direction,
                );
                return (
                  <UIText key={condition.key} as="div" size="md">
                    <UIText color="text-mid">
                      {conditionIndex === 0 ? "If" : "and"}
                    </UIText>{" "}
                    <UIText weight="medium">
                      {lower(MATCH_OPTIONS, condition.match)}{" "}
                      {lower(METRICS_OPTIONS, condition.metrics)}
                    </UIText>{" "}
                    are {direction ? <Outcome option={direction} /> : null}
                  </UIText>
                );
              })}
              <UIText as="div" size="md">
                <UIText weight="medium">Then</UIText>{" "}
                {then ? <Outcome option={then} /> : null}
              </UIText>
            </Flex>
          </Frame>
        );
      })}
      <Frame mb="0" p="3" style={{ backgroundColor: "var(--gray-a2)" }}>
        <UIText as="div" size="md">
          <UIText weight="medium">Otherwise</UIText>{" "}
          {defaultAction ? <Outcome option={defaultAction} /> : null}
        </UIText>
      </Frame>
    </Flex>
  );
}

const DecisionCriteriaModalContent: FC<DecisionCriteriaModalContentProps> = ({
  decisionCriteriaFormProps,
  editable = true,
  showNameAndDescription = true,
}) => {
  const {
    addRule,
    form,
    removeRule,
    addCondition,
    removeCondition,
    updateCondition,
    updateRuleAction,
  } = decisionCriteriaFormProps;

  if (!editable) {
    return (
      <ReadOnlyCriteria
        form={form}
        showNameAndDescription={showNameAndDescription}
      />
    );
  }

  // Handle add rule click with propagation prevention
  const handleAddRuleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    addRule();
  };

  return (
    <Flex direction="column" gap="2">
      <Flex direction="column" gap="1">
        <Text weight="bold" size="2">
          Name
        </Text>
        <div className="form-group">
          <input
            type="text"
            className="form-control"
            placeholder="Decision Criteria Name"
            value={form.watch("name")}
            onChange={(e) => form.setValue("name", e.target.value)}
            required
          />
        </div>
        <Text weight="bold" size="2">
          Description
        </Text>
        <div className="form-group">
          <Field
            textarea
            placeholder="(optional)"
            value={form.watch("description")}
            onChange={(e) => form.setValue("description", e.target.value)}
            minRows={1}
          />
        </div>
      </Flex>

      <Text weight="bold" size="2">
        Rules
      </Text>
      <Text size="2">
        Rules are evaluated in order. If a rule matches, an action is
        recommended and no further rules are evaluated.
      </Text>

      {form.watch("rules").map((rule, ruleIndex) => (
        <Flex
          key={rule.key}
          className="appbox mb-1 mt-1"
          direction="column"
          gap="2"
          p="2"
        >
          <Flex justify="between" align="center" mb="1">
            <Text weight="bold" size="2">
              Rule {ruleIndex + 1}
            </Text>
            {ruleIndex > 0 && (
              <IconButton
                variant="ghost"
                color="red"
                size="1"
                onClick={() => removeRule(rule.key)}
              >
                <PiTrash />
              </IconButton>
            )}
          </Flex>

          {rule.conditions.map((condition, conditionIndex) => (
            <Flex key={condition.key} direction="column">
              {/* The label and delete button keep to the first line of the
                  selects. */}
              <Flex align="start" gap="4" width="100%">
                <Flex
                  width={LABEL_WIDTH}
                  height="var(--space-6)"
                  align="center"
                  flexShrink="0"
                >
                  <Text size="2" color={"gray"}>
                    {conditionIndex === 0 ? "If" : "and"}
                  </Text>
                </Flex>

                {/* Side by side while they fit, then wrapping. */}
                <Flex flexGrow="1" minWidth="0" wrap="wrap" gapX="4" gapY="2">
                  <Box style={{ flex: 1 }}>
                    <Select
                      size={"md"}
                      value={condition.match}
                      setValue={(value) =>
                        updateCondition(rule.key, condition.key, "match", value)
                      }
                    >
                      {MATCH_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </Select>
                  </Box>

                  <Box style={{ flex: 1 }}>
                    <Select
                      size={"md"}
                      value={condition.metrics}
                      setValue={(value) => {
                        if (value === "guardrails") {
                          updateCondition(
                            rule.key,
                            condition.key,
                            "direction",
                            "statsigLoser",
                          );
                        }
                        updateCondition(
                          rule.key,
                          condition.key,
                          "metrics",
                          value,
                        );
                      }}
                    >
                      {METRICS_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </Select>
                  </Box>

                  <Box style={{ flex: 1 }}>
                    <Select
                      size={"md"}
                      value={condition.direction}
                      setValue={(value) =>
                        updateCondition(
                          rule.key,
                          condition.key,
                          "direction",
                          value,
                        )
                      }
                      disabled={condition.metrics === "guardrails"}
                    >
                      {(condition.metrics === "goals"
                        ? GOAL_DIRECTION_OPTIONS
                        : GUARDRAIL_DIRECTION_OPTIONS
                      ).map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          <Flex align="center" gap="1">
                            {option.icon}
                            <Text key={option.value} color={option.color}>
                              {option.label}
                            </Text>
                          </Flex>
                        </SelectItem>
                      ))}
                    </Select>
                  </Box>
                </Flex>

                <Flex
                  width="40px"
                  height="var(--space-6)"
                  align="center"
                  justify="end"
                  flexShrink="0"
                >
                  {conditionIndex > 0 && (
                    <IconButton
                      variant="ghost"
                      color="red"
                      size="1"
                      onClick={() => removeCondition(rule.key, condition.key)}
                    >
                      <PiTrash />
                    </IconButton>
                  )}
                </Flex>
              </Flex>

              {conditionIndex < rule.conditions.length - 1 && (
                <Separator size="4" mt="2" />
              )}
            </Flex>
          ))}

          <Flex justify="start" mt="1" mb="1">
            <Text
              as="span"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                addCondition(rule.key);
              }}
              color="purple"
              style={{
                cursor: "pointer",
              }}
            >
              <Flex align="center" gap="1">
                <FaPlusCircle size={10} />
                <span>Add condition</span>
              </Flex>
            </Text>
          </Flex>

          <Flex gap="4" align="center" width="100%">
            <Box width={LABEL_WIDTH} flexShrink="0">
              <Text weight="medium" size="2">
                Then
              </Text>
            </Box>
            <Flex width="100%" align="center" style={{ gridColumn: "span 11" }}>
              <Select
                size={"md"}
                value={rule.action}
                setValue={(value) =>
                  updateRuleAction(
                    rule.key,
                    value as "ship" | "rollback" | "review",
                  )
                }
              >
                {ACTION_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    <Flex align="center" gap="1">
                      {option.icon}
                      <Text color={option.color}>{option.label}</Text>
                    </Flex>
                  </SelectItem>
                ))}
              </Select>
            </Flex>
          </Flex>
        </Flex>
      ))}
      <Flex justify="start" mt="1" mb="1">
        <Text
          as="span"
          onClick={handleAddRuleClick}
          color="purple"
          style={{
            cursor: "pointer",
          }}
        >
          <Flex align="center" gap="1">
            <FaPlusCircle size={10} />
            <span>Add rule</span>
          </Flex>
        </Text>
      </Flex>

      <Flex direction="column" gap="1" className="appbox bg-light p-2 mb-0">
        <Flex gap="4" align="center" width="100%">
          <Box width={LABEL_WIDTH} flexShrink="0">
            <Text weight="medium" size="2">
              Otherwise
            </Text>
          </Box>
          <Select
            size={"md"}
            value={form.watch("defaultAction")}
            setValue={(value) =>
              form.setValue(
                "defaultAction",
                value as "ship" | "rollback" | "review",
              )
            }
          >
            {ACTION_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <Flex align="center" gap="1">
                  {option.icon}
                  <Text color={option.color}>{option.label}</Text>
                </Flex>
              </SelectItem>
            ))}
          </Select>
        </Flex>
      </Flex>
    </Flex>
  );
};

export default DecisionCriteriaModalContent;
