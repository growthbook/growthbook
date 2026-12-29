import { PiX } from "react-icons/pi";
import { DOMMutation, VisualChange } from "shared/types/visual-changeset";
import React, { FC, useCallback, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import FieldIndicator, { FieldIndicatorCorner } from "@/ui/FieldIndicator";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import Button from "@/ui/Button";
import Tooltip from "@/components/Tooltip/Tooltip";
import Callout from "@/ui/Callout";

const actionValues = ["append", "set", "remove"];
const flush = { marginBottom: 0 };

const EditDOMMutationsModal: FC<{
  owner: { status: string; noun: string };
  visualChange: VisualChange;
  close: () => void;
  onSave: (newVisualChange: VisualChange) => void;
}> = ({ owner, close, visualChange, onSave }) => {
  const [newVisualChange, setNewVisualChange] =
    useState<VisualChange>(visualChange);
  const [useAdvanced, setUseAdvanced] = useState(false);

  const [newDOMMutationErrors, setNewDOMMutationErrors] = useState<string[]>(
    [],
  );

  const deleteCustomJS = useCallback(() => {
    setNewVisualChange({
      ...newVisualChange,
      js: "",
    });
  }, [newVisualChange, setNewVisualChange]);

  const deleteGlobalCSS = useCallback(() => {
    setNewVisualChange({
      ...newVisualChange,
      css: "",
    });
  }, [newVisualChange, setNewVisualChange]);

  const deleteDOMMutation = useCallback(
    (index: number) => {
      setNewVisualChange({
        ...newVisualChange,
        domMutations: newVisualChange.domMutations.filter(
          (_m, i) => i !== index,
        ),
      });
    },
    [newVisualChange, setNewVisualChange],
  );

  const setDOMMutation = useCallback(
    (index: number, updates: DOMMutation) => {
      setNewVisualChange((prevVisualChange) => ({
        ...prevVisualChange,
        domMutations: prevVisualChange.domMutations.map((m, i) =>
          i === index ? updates : m,
        ),
      }));
    },
    [setNewVisualChange],
  );

  const addDOMMutation = useCallback(
    (updates: DOMMutation) => {
      setNewVisualChange((prevVisualChange) => ({
        ...prevVisualChange,
        domMutations: [...prevVisualChange.domMutations, updates],
      }));
    },
    [setNewVisualChange],
  );

  const setDOMMutationErrors = useCallback(
    (index: number, error: string) => {
      setNewDOMMutationErrors((errors) => {
        const newErrors = [...errors];
        newErrors[index] = error;
        return newErrors;
      });
    },
    [setNewDOMMutationErrors],
  );

  const validateDOMMutations = useCallback(
    (index: number, mutations) => {
      try {
        /*
        valid DOM mutation object. No other keys are allowed:
          selector: string;
          attribute: string;
          action: 'append' | 'set' | 'remove';
          value?: string;
          parentSelector?: string;
          insertBeforeSelector?: string;
         */
        if (mutations.selector === undefined) {
          throw new Error("selector key is required");
        }
        if (mutations.attribute === undefined) {
          throw new Error("attribute key is required");
        }
        if (mutations.action === undefined) {
          throw new Error("action key is required");
        }
        if (!["append", "set", "remove"].includes(mutations.action)) {
          throw new Error("action must be one of 'append', 'set', or 'remove'");
        }
        // check to make sure the object has no non-defined keys
        if (Object.keys(mutations).length > 3) {
          Object.keys(mutations).forEach((key) => {
            if (
              ![
                "selector",
                "attribute",
                "action",
                "value",
                "parentSelector",
                "insertBeforeSelector",
              ].includes(key)
            ) {
              throw new Error(`Invalid key: ${key}`);
            }
          });
        }

        setDOMMutation(index, mutations);
        setDOMMutationErrors(index, "");
        return true;
      } catch (e) {
        setDOMMutationErrors(index, e.message);
        return false;
      }
    },
    [setDOMMutation, setDOMMutationErrors],
  );

  const checkValidDOMMutations = useCallback(() => {
    let valid = true;
    newVisualChange?.domMutations.forEach((m, i) => {
      if (!validateDOMMutations(i, m)) {
        valid = false;
      }
    });
    return valid;
  }, [newVisualChange?.domMutations, validateDOMMutations]);

  const editableDomEditFields = useCallback(
    (i: number, domChanges: DOMMutation) => {
      try {
        return (
          <Box p="3" px="4" className="appbox">
            <Flex justify="between" gap="4" align="start" mb="2">
              <Flex direction="column" gap="4" flexGrow="1">
                <Grid columns={{ initial: "1", sm: "2fr 1fr 1fr" }} gap="4">
                  <Box>
                    <Field
                      label="Selector"
                      containerStyle={flush}
                      helpText="CSS selector for the element to modify"
                      value={domChanges?.selector || ""}
                      onChange={(e) => {
                        const newMutation = {
                          ...domChanges,
                          selector: e.target.value,
                        };
                        setDOMMutation(i, newMutation);
                      }}
                    />
                  </Box>
                  <Box>
                    <SelectField
                      label="Action"
                      containerStyle={flush}
                      options={[
                        { value: "append", label: "Append" },
                        { value: "set", label: "Set" },
                        { value: "remove", label: "Remove" },
                      ]}
                      value={domChanges?.action}
                      onChange={(val: "append" | "set" | "remove") => {
                        if (!actionValues.includes(val)) {
                          return;
                        }
                        const newMutation = { ...domChanges, action: val };
                        setDOMMutation(i, newMutation);
                      }}
                    />
                  </Box>
                  <Box>
                    <Field
                      label="Attribute"
                      containerStyle={flush}
                      value={domChanges?.attribute}
                      helpText={
                        <>
                          DOM attribute to modify{" "}
                          <Tooltip body="Use 'html' to set the contents of this DOM element" />
                        </>
                      }
                      onChange={(e) => {
                        const newMutation = {
                          ...domChanges,
                          attribute: e.target.value,
                        };
                        setDOMMutation(i, newMutation);
                      }}
                    />
                  </Box>
                </Grid>
                <Field
                  label="Value"
                  containerStyle={flush}
                  textarea
                  value={domChanges?.value}
                  onChange={(e) => {
                    const newMutation = {
                      ...domChanges,
                      value: e.target.value,
                    };
                    setDOMMutation(i, newMutation);
                  }}
                />
                <Flex justify="end">
                  <Link size="sm" onClick={() => setUseAdvanced(!useAdvanced)}>
                    {useAdvanced ||
                    domChanges?.insertBeforeSelector ||
                    domChanges?.parentSelector
                      ? "Hide advanced"
                      : "Show advanced"}
                  </Link>
                </Flex>
                {(useAdvanced ||
                  domChanges?.insertBeforeSelector ||
                  domChanges?.parentSelector) && (
                  <Grid columns={{ initial: "1", sm: "2" }} gap="4">
                    <Box>
                      <Field
                        label="Insert Before Selector"
                        containerStyle={flush}
                        value={domChanges?.insertBeforeSelector || ""}
                        onChange={(e) => {
                          if (!e.target.value) {
                            // remove the key if it's empty
                            const newMutation = domChanges;
                            if (newMutation?.insertBeforeSelector) {
                              delete newMutation.insertBeforeSelector;
                            }
                            setDOMMutation(i, newMutation);
                          } else {
                            const newMutation = {
                              ...domChanges,
                              insertBeforeSelector: e.target.value,
                            };
                            setDOMMutation(i, newMutation);
                          }
                        }}
                      />
                    </Box>
                    <Box>
                      <Field
                        label="Parent Selector"
                        containerStyle={flush}
                        value={domChanges?.parentSelector || ""}
                        onChange={(e) => {
                          if (!e.target.value) {
                            // remove the key if it's empty
                            const newMutation = domChanges;
                            if (newMutation?.parentSelector) {
                              delete newMutation.parentSelector;
                            }
                            setDOMMutation(i, newMutation);
                          } else {
                            const newMutation = {
                              ...domChanges,
                              parentSelector: e.target.value,
                            };
                            setDOMMutation(i, newMutation);
                          }
                        }}
                      />
                    </Box>
                  </Grid>
                )}
              </Flex>
              <Button
                variant="ghost"
                color="red"
                onClick={() => {
                  deleteDOMMutation(i);
                }}
              >
                Delete
              </Button>
            </Flex>

            {newDOMMutationErrors[i] && (
              <div className="text-danger">
                <small>{newDOMMutationErrors[i]}</small>
              </div>
            )}
          </Box>
        );
      } catch (e) {
        return (
          <div className="text-danger">
            <small>Invalid JSON</small>
          </div>
        );
      }
    },
    [deleteDOMMutation, newDOMMutationErrors, setDOMMutation, useAdvanced],
  );

  const onSubmit = () => {
    if (!checkValidDOMMutations()) throw new StopSubmit();
    onSave(newVisualChange);
  };

  const hasErrors = newDOMMutationErrors.some((e) => e);
  return (
    <ModalStandard
      trackingEventModalType=""
      open
      close={close}
      size="lg"
      header="Edit Visual Changes"
      submit={onSubmit}
      cta="Apply"
      ctaEnabled={!hasErrors}
      ctaDisabledReason="Please fix the errors with DOM mutators"
    >
      <Flex direction="column" gap="6">
        {owner.status === "running" && (
          <Callout status="warning">
            <strong>Warning:</strong> This {owner.noun} is currently running.
            Any changes made here may introduce unpredictable effects in your{" "}
            {owner.noun} results.
          </Callout>
        )}
        <Box>
          <Heading as="h4" size="md" mb="2">
            Global CSS
          </Heading>
          <div className="gb-field-indicator-host">
            <Field
              textarea
              minRows={5}
              value={newVisualChange.css}
              onChange={(e) => {
                setNewVisualChange({
                  ...newVisualChange,
                  css: e.target.value,
                });
              }}
              containerStyle={flush}
            />
            {newVisualChange.css ? (
              <FieldIndicatorCorner>
                <FieldIndicator label="Clear" onClick={deleteGlobalCSS} reveal>
                  <PiX />
                </FieldIndicator>
              </FieldIndicatorCorner>
            ) : null}
          </div>
        </Box>

        <Box>
          <Heading as="h4" size="md" mb="2">
            Custom JS
          </Heading>
          <div className="gb-field-indicator-host">
            <Field
              textarea
              minRows={5}
              value={newVisualChange.js}
              onChange={(e) => {
                setNewVisualChange({
                  ...newVisualChange,
                  js: e.target.value,
                });
              }}
              containerStyle={flush}
            />
            {newVisualChange.js ? (
              <FieldIndicatorCorner>
                <FieldIndicator label="Clear" onClick={deleteCustomJS} reveal>
                  <PiX />
                </FieldIndicator>
              </FieldIndicatorCorner>
            ) : null}
          </div>
        </Box>

        <Box>
          <Heading as="h4" size="md" mb="2">
            DOM Mutations
          </Heading>
          <Flex direction="column" gap="4" align="start">
            {newVisualChange?.domMutations.length ? (
              newVisualChange.domMutations.map((dm, i) => (
                <Box key={i} width="100%">
                  {editableDomEditFields(i, dm)}
                </Box>
              ))
            ) : (
              <Text color="text-low">No DOM mutations</Text>
            )}
            <Button
              variant="soft"
              onClick={() => {
                addDOMMutation({ selector: "", action: "set", attribute: "" });
              }}
            >
              Add DOM Mutation
            </Button>
          </Flex>
        </Box>
      </Flex>
    </ModalStandard>
  );
};

export default EditDOMMutationsModal;
