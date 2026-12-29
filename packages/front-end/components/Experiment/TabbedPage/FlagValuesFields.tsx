import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import { FeatureInterface, FeatureValueType } from "shared/types/feature";
import EditorBelowMarker from "@/components/Configs/EditorBelowMarker";
import FeatureValueField from "@/components/Features/FeatureValueField";
import SparsePatchToggle from "@/components/Features/SparsePatchToggle";
import { ValueDiffProvider } from "@/components/Features/ValueDiffContext";
import { FIVE_LINES_HEIGHT } from "@/components/Forms/CodeTextArea";
import Text from "@/ui/Text";
import VariationLabel from "@/ui/VariationLabel";
import { variationLabel } from "./variationValues";
import styles from "./VariationValuesTable.module.scss";

// A JSON or Config-backed value is edited at the row's width, under it.
function valueTakesRow(
  valueType: FeatureValueType,
  configBackingOptionKeys?: string[],
): boolean {
  return !!configBackingOptionKeys || valueType === "json";
}

// A variation's value in its table row.
export function VariationValueCells({
  feature,
  valueType,
  id,
  value,
  setValue,
  sparse,
  sparseStartsFull,
  configBackingOptionKeys,
  marker = true,
}: {
  // Absent while the flag is still being created.
  feature?: FeatureInterface;
  valueType: FeatureValueType;
  id: string;
  value: string;
  setValue: (value: string) => void;
  // False where the value's column is the table's only other one, so an
  // editor under the row needs no pointing at.
  marker?: boolean;
  sparse: boolean;
  // Sparse values open showing the full value, for ones being created.
  sparseStartsFull?: boolean;
  configBackingOptionKeys?: string[];
}) {
  const configBacked = !!configBackingOptionKeys;
  const stacked = valueTakesRow(valueType, configBackingOptionKeys);
  const field = (
    <Box width="100%" minWidth="0">
      <FeatureValueField
        id={id}
        value={value}
        setValue={setValue}
        valueType={valueType}
        feature={feature}
        renderJSONInline
        codeInputDefaultHeight={FIVE_LINES_HEIGHT}
        sparse={sparse}
        sparseStartsFull={sparseStartsFull}
        allowConfigBacking={configBacked}
        configBackingOptionKeys={configBackingOptionKeys}
        configBackingShowPatch={configBacked}
        lockConfigBacking={configBacked}
        collapseEmptyOverrides
        compact
        size="md"
        fullWidth
      />
    </Box>
  );
  return (
    <>
      <div className={styles.cell}>
        {!stacked ? field : marker ? <EditorBelowMarker /> : null}
      </div>
      {stacked ? (
        <div className={clsx(styles.cell, styles.belowCell)}>{field}</div>
      ) : null}
    </>
  );
}

export default function FlagValuesFields({
  feature,
  valueType,
  variations,
  values,
  setValue,
  sparse,
  setSparse,
  sparseStartsFull,
  configBackingOptionKeys,
}: {
  feature?: FeatureInterface;
  valueType: FeatureValueType;
  variations: { id: string; name: string; index: number }[];
  values: Record<string, string>;
  setValue: (variationId: string, value: string) => void;
  sparse: boolean;
  // Offers the sparse switch. One setting covers every value, so it rewrites
  // them all.
  setSparse?: (sparse: boolean) => void;
  sparseStartsFull?: boolean;
  configBackingOptionKeys?: string[];
}) {
  const valueBelow = valueTakesRow(valueType, configBackingOptionKeys);
  return (
    <Box className="appbox" mb="0" style={{ overflow: "hidden" }}>
      <ValueDiffProvider>
        <div
          className={styles.grid}
          style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.6fr)" }}
        >
          <div className={clsx(styles.headerCell, styles.pinnedStart)}>
            <Text weight="semibold">
              {valueBelow ? "Variation values" : "Variations"}
            </Text>
          </div>
          <div className={clsx(styles.headerCell, styles.lastColumn)}>
            <Flex
              align="center"
              justify={valueBelow ? "end" : "between"}
              gap="3"
              width="100%"
            >
              {/* A column left empty needs no name. */}
              {valueBelow ? null : <Text weight="semibold">Value</Text>}
              {setSparse ? (
                <SparsePatchToggle checked={sparse} onChange={setSparse} />
              ) : null}
            </Flex>
          </div>
          {variations.map((v) => (
            <div key={v.id} id={`flag-values-${v.id}`} className={styles.row}>
              <div className={clsx(styles.cell, styles.pinnedStart)}>
                <div className={styles.fieldLine}>
                  <VariationLabel number={v.index} name={variationLabel(v)} />
                </div>
              </div>
              <VariationValueCells
                feature={feature}
                valueType={valueType}
                id={`flag-values-${feature?.id ?? "new"}-${v.id}`}
                value={values[v.id] ?? ""}
                setValue={(next) => setValue(v.id, next)}
                sparse={sparse}
                sparseStartsFull={sparseStartsFull}
                configBackingOptionKeys={configBackingOptionKeys}
                marker={false}
              />
            </div>
          ))}
        </div>
      </ValueDiffProvider>
    </Box>
  );
}
