import React, { useCallback, useEffect, useMemo, useState } from "react";
import { SDKAttribute, SDKAttributeSchema } from "shared/types/organization";
import { ArchetypeAttributeValues } from "shared/types/archetype";
import isEqual from "lodash/isEqual";
import format from "date-fns/format";
import { Box, Flex } from "@radix-ui/themes";
import { PiBracketsCurly, PiTable } from "react-icons/pi";
import { useAttributeSchema } from "@/services/features";
import Field from "@/components/Forms/Field";
import SegmentedControl from "@/ui/SegmentedControl";
import { CollapseTrigger } from "@/ui/Collapse";
import Button from "@/ui/Button";
import ScrollArea from "@/ui/ScrollArea";
import Text from "@/ui/Text";
import SectionFrame from "@/components/SectionFrame";
import useMediaQuery from "@/hooks/useMediaQuery";
import { SMALL_PHONE_QUERY } from "@/components/Layout/constants";
import Switch from "@/ui/Switch";
import SelectField from "@/components/Forms/SelectField";
import MultiSelectField from "@/ui/MultiSelectField";
import DatePicker from "@/components/DatePicker";
import styles from "./AttributeForm.module.scss";

export interface Props {
  onChange: (attributes: ArchetypeAttributeValues) => void;
  attributeValues: ArchetypeAttributeValues;
  archetypeId?: string;
  jsonCTA?: string;
  useJSONButton?: boolean;
  // Below the form, in both views.
  footer?: React.ReactNode;
  // Folds the form under its header, which then opens and shuts it.
  collapsible?: { open: boolean; setOpen: (open: boolean) => void };
}

export default function AttributeForm({
  onChange,
  attributeValues = {},
  archetypeId,
  jsonCTA = "Test Attributes",
  useJSONButton = true,
  footer,
  collapsible,
}: Props) {
  const phone = useMediaQuery(SMALL_PHONE_QUERY);
  // Null until mounted, so the first onChange fires even with no values
  const [formValues, setFormValues] = useState<ArchetypeAttributeValues | null>(
    null,
  );
  const [jsonAttributes, setJsonAttributes] = useState("{}");
  const [jsonErrors, setJsonErrors] = useState<string | null>();
  const [activeTab, setActiveTab] = useState<"simple" | "adv">("simple");

  const attributeSchema = useAttributeSchema(true);

  const orderedAttributes = useMemo<SDKAttributeSchema>(
    () => [
      ...attributeSchema.filter((o) => !o.archived),
      ...attributeSchema.filter((o) => o.archived),
    ],
    [attributeSchema],
  );

  const attributesMap = useMemo(() => {
    return new Map(
      orderedAttributes.map((attr) => {
        const defaultValue = attributeValues[attr.property]
          ? attributeValues[attr.property]
          : attr.datatype === "boolean"
            ? false
            : attr.datatype === "string[]" || attr.datatype === "number[]"
              ? []
              : undefined;
        return [
          attr.property,
          {
            ...attr,
            defaultValue,
            value: attributeValues[attr.property] ?? defaultValue,
          },
        ];
      }),
    );
  }, [orderedAttributes, attributeValues]);

  const attributeFormValues = useMemo(() => {
    return new Map(
      orderedAttributes.map((attr) => [
        attr.property,
        attributeValues[attr.property] ??
          attributesMap.get(attr.property)?.defaultValue ??
          "",
      ]),
    );
  }, [orderedAttributes, attributeValues, attributesMap]);

  // filter out empty values (for some types at least)
  const updateFormValues = useCallback(
    (skipJsonUpdate = false) => {
      const filteredValues = Array.from(attributeFormValues.entries())
        .filter(([key, value]) => {
          if (
            attributesMap.get(key)?.datatype === "string" ||
            attributesMap.get(key)?.datatype === "number"
          ) {
            return value !== "";
          } else if (
            attributesMap.get(key)?.datatype === "string[]" ||
            attributesMap.get(key)?.datatype === "number[]"
          ) {
            return !(Array.isArray(value) && value.length === 0);
          } else if (attributesMap.get(key)?.datatype === "enum") {
            return value !== "";
          } else {
            return true;
          }
        })
        .reduce(
          (obj, [key, value]) => {
            return { ...obj, [key]: value };
          },
          // Not shown in the form, but saving must keep them
          Object.fromEntries(
            Object.entries(attributeValues).filter(
              ([key]) => !attributesMap.has(key),
            ),
          ),
        );
      const newValues = filteredValues ?? {};
      if (!isEqual(newValues, formValues)) {
        setFormValues(newValues);
        if (!skipJsonUpdate)
          setJsonAttributes(JSON.stringify(filteredValues, null, 2));
        onChange(filteredValues);
      }
    },
    [attributeFormValues, attributeValues, attributesMap, formValues, onChange],
  );

  useEffect(() => {
    // When the archetype changes, update the form values (this makes sure the JSON tab works correctly)
    updateFormValues();
  }, [archetypeId, updateFormValues]);

  const attributeInput = (attribute: SDKAttribute, i: number) => {
    if (attribute.archived) return null;
    let value = attributeFormValues.get(attribute.property);
    let dateValue = "";
    let options: { value: string; label: string }[] = [];
    if (
      attribute.datatype === "string[]" ||
      attribute.datatype === "number[]"
    ) {
      // prep for use in MultiSelectField
      if (Array.isArray(value)) {
        options = value.map((v: string | number) => ({
          value: String(v),
          label: String(v),
        }));
      } else if (typeof value === "string" || typeof value === "number") {
        const strValue = String(value);
        options = [{ value: strValue, label: strValue }];
        value = [value];
      }
    } else if (attribute.datatype === "string") {
      if (attribute.format === "date") {
        dateValue = typeof value === "string" ? value : "";
      }
    }
    return (
      <div className={styles.row} key={"formInput" + i}>
        <div className={styles.name}>{attribute.property}</div>
        <div className={styles.value}>
          {attribute.datatype === "boolean" ? (
            <Switch
              my="1"
              id={"form-toggle" + attribute.property}
              value={!!attributeFormValues.get(attribute.property)}
              onChange={(value) => {
                attributeFormValues.set(attribute.property, value);
                updateFormValues();
              }}
            />
          ) : attribute.datatype === "enum" ? (
            <SelectField
              size="legacy"
              value={value as string}
              onChange={(v) => {
                // on change here does not trigger the form to change
                attributeFormValues.set(attribute.property, v);
                updateFormValues();
              }}
              placeholder="Select..."
              options={
                attribute?.enum?.split(",").map((d) => ({
                  value: d.trim(),
                  label: d.trim(),
                })) ?? []
              }
              className=""
            />
          ) : attribute.datatype === "string[]" ? (
            <MultiSelectField
              legacyHeight
              options={options}
              value={Array.isArray(value) ? value : []}
              onChange={(value) => {
                attributeFormValues.set(attribute.property, value);
                updateFormValues();
              }}
              creatable={true}
            />
          ) : attribute.datatype === "number[]" ? (
            <MultiSelectField
              legacyHeight
              options={options}
              value={Array.isArray(value) ? value.map(String) : []}
              onChange={(value) => {
                const numArray = value.map((v) => {
                  const num = Number(v);
                  return isNaN(num) ? v : num;
                });
                attributeFormValues.set(attribute.property, numArray);
                updateFormValues();
              }}
              creatable={true}
            />
          ) : attribute.datatype === "string" ? (
            <>
              {attribute.format === "date" ? (
                <DatePicker
                  precision="datetime"
                  date={dateValue ? new Date(dateValue) : undefined}
                  setDate={(v) => {
                    attributeFormValues.set(
                      attribute.property,
                      v ? format(v, "yyyy-MM-dd'T'HH:mm") : "",
                    );
                    updateFormValues();
                  }}
                />
              ) : (
                <Field
                  size="legacy"
                  className=""
                  value={value as string}
                  onChange={(e) => {
                    attributeFormValues.set(attribute.property, e.target.value);
                    updateFormValues();
                  }}
                />
              )}
            </>
          ) : attribute.datatype === "number" ? (
            <Field
              size="legacy"
              className=""
              type="number"
              value={value as string}
              onChange={(e) => {
                const numValue =
                  e.target.value === "" ? "" : Number(e.target.value);
                attributeFormValues.set(attribute.property, numValue);
                updateFormValues();
              }}
            />
          ) : (
            <Field
              size="legacy"
              className=""
              value={value as string}
              onChange={(e) => {
                attributeFormValues.set(attribute.property, e.target.value);
                updateFormValues();
              }}
            />
          )}
        </div>
      </div>
    );
  };

  const applyJson = (text: string) => {
    try {
      const parsed = JSON.parse(text);
      setFormValues(parsed);
      onChange(parsed);
    } catch (e) {
      setJsonErrors(e.message);
    }
  };

  const switchTab = (v: "simple" | "adv") => {
    setActiveTab(v);
    if (v === "adv") applyJson(jsonAttributes);
    else updateFormValues(true);
  };

  const open = collapsible?.open ?? true;
  // Values too, so a switch left off reads as "false" rather than as a
  // field someone picked.
  const setValues = Object.entries(attributeValues)
    .filter(
      ([, v]) =>
        v !== "" &&
        v !== null &&
        v !== undefined &&
        !(Array.isArray(v) && v.length === 0),
    )
    .map(([k, v]) => {
      const shown = JSON.stringify(v);
      return `${k} = ${shown.length > 24 ? shown.slice(0, 23) + "…" : shown}`;
    });

  const body = (
    <>
      {activeTab === "simple" ? (
        <div className={styles.attributeBox}>
          <ScrollArea
            direction="vertical"
            // A fade masks the row menus, which open inside the box.
            edgeCue="shadow"
            skipEdges={["top"]}
            style={{ maxHeight: 320 }}
          >
            <div className={styles.attrHeader}>
              <span>Name</span>
              <span>Value</span>
            </div>
            {orderedAttributes.length ? (
              orderedAttributes.map((attribute, i) =>
                attributeInput(attribute, i),
              )
            ) : (
              <div className={styles.row}>No attributes defined yet</div>
            )}
          </ScrollArea>
        </div>
      ) : (
        <>
          <Field
            label="JSON values"
            value={jsonAttributes}
            onChange={(e) => {
              setJsonAttributes(e.target.value);
              setJsonErrors(null);
            }}
            onBlur={(e) => applyJson(e.target.value)}
            textarea={true}
            minRows={16}
            containerClassName="mb-0"
            helpText="Enter user attributes in JSON format"
            error={jsonErrors ? `Error parsing JSON: ${jsonErrors}` : undefined}
          />
          {useJSONButton && (
            <Flex justify="end" mt="3">
              <Button type="submit" onClick={() => applyJson(jsonAttributes)}>
                {jsonCTA}
              </Button>
            </Flex>
          )}
        </>
      )}
      {footer && <Box mt="4">{footer}</Box>}
    </>
  );

  return (
    <SectionFrame
      title={
        collapsible ? (
          <CollapseTrigger
            open={collapsible.open}
            onOpenChange={collapsible.setOpen}
            caret="start"
          >
            <Text size="md" weight="medium">
              {open ? "Attributes" : "Edit attributes"}
            </Text>
          </CollapseTrigger>
        ) : (
          "Attributes"
        )
      }
      actions={
        open ? (
          <SegmentedControl
            aria-label="View"
            narrow={phone}
            cycle={phone}
            value={activeTab}
            setValue={switchTab}
            options={
              phone
                ? [
                    {
                      value: "simple",
                      ariaLabel: "Form",
                      label: <PiTable size={16} />,
                    },
                    {
                      value: "adv",
                      ariaLabel: "JSON",
                      label: <PiBracketsCurly size={16} />,
                    },
                  ]
                : [
                    { value: "simple", label: "Form" },
                    { value: "adv", label: "JSON" },
                  ]
            }
          />
        ) : undefined
      }
      collapsed={!open}
      description={
        open
          ? undefined
          : setValues.length
            ? `${setValues.slice(0, 4).join(", ")}${
                setValues.length > 4 ? `, and ${setValues.length - 4} more` : ""
              }`
            : "No attributes set yet, so these results are for an anonymous user"
      }
    >
      {body}
    </SectionFrame>
  );
}
