import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import { FeatureInterface } from "shared/types/feature";
import EditorBelowMarker from "@/components/Configs/EditorBelowMarker";
import FeatureValueField from "@/components/Features/FeatureValueField";
import SparsePatchToggle from "@/components/Features/SparsePatchToggle";
import { ValueDiffProvider } from "@/components/Features/ValueDiffContext";
import { FIVE_LINES_HEIGHT } from "@/components/Forms/CodeTextArea";
import Text from "@/ui/Text";
import VariationLabel from "@/ui/VariationLabel";
import { variationLabel } from "./variationValues";
import styles from "./VariationValuesTable.module.scss";

// A variation's value in its table row. A JSON or Config-backed value is
// edited at the row's width, under it.
export function VariationValueCells({
  feature,
  id,
  value,
  setValue,
  sparse,
  sparseStartsFull,
  configBackingOptionKeys,
}: {
  feature: FeatureInterface;
  id: string;
  value: string;
  setValue: (value: string) => void;
  sparse: boolean;
  // Sparse values open showing the full value, for ones being created.
  sparseStartsFull?: boolean;
  configBackingOptionKeys?: string[];
}) {
  const configBacked = !!configBackingOptionKeys;
  const stacked = configBacked || feature.valueType === "json";
  const field = (
    <Box width="100%" minWidth="0">
      <FeatureValueField
        id={id}
        value={value}
        setValue={setValue}
        valueType={feature.valueType}
        feature={feature}
        renderJSONInline
        codeInputDefaultHeight={FIVE_LINES_HEIGHT}
        sparse={sparse}
        sparseStartsFull={sparseStartsFull}
        allowConfigBacking={configBacked}
        configBackingOptionKeys={configBackingOptionKeys}
        configBackingShowPatch={configBacked}
        lockConfigBacking={configBacked}
        useDropdown
        compact
        size="md"
        fullWidth
      />
    </Box>
  );
  return (
    <>
      <div className={styles.cell}>
        {stacked ? <EditorBelowMarker /> : field}
      </div>
      {stacked ? (
        <div className={clsx(styles.cell, styles.belowCell)}>{field}</div>
      ) : null}
    </>
  );
}

export default function FlagValuesFields({
  feature,
  variations,
  values,
  setValue,
  sparse,
  setSparse,
  sparseStartsFull,
  configBackingOptionKeys,
}: {
  feature: FeatureInterface;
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
  return (
    <Box className="appbox" mb="0" style={{ overflow: "hidden" }}>
      <ValueDiffProvider>
        <div
          className={styles.grid}
          style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.6fr)" }}
        >
          <div className={clsx(styles.headerCell, styles.pinnedStart)}>
            <Text weight="semibold">Variations</Text>
          </div>
          <div className={clsx(styles.headerCell, styles.lastColumn)}>
            <Flex align="center" justify="between" gap="3" width="100%">
              <Text weight="semibold">Value</Text>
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
                id={`flag-values-${feature.id}-${v.id}`}
                value={values[v.id] ?? ""}
                setValue={(next) => setValue(v.id, next)}
                sparse={sparse}
                sparseStartsFull={sparseStartsFull}
                configBackingOptionKeys={configBackingOptionKeys}
              />
            </div>
          ))}
        </div>
      </ValueDiffProvider>
    </Box>
  );
}
