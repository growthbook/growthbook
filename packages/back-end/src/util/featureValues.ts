import { FeatureInterface, FeatureRule } from "shared/types/feature";
import { FeatureRevisionInterface } from "shared/types/feature-revision";
import { isSparseRule, validateFeatureValue } from "shared/util";
import isEqual from "lodash/isEqual";
import { BadRequestError } from "./errors";

export type FeatureValues = Partial<
  Pick<FeatureInterface, "defaultValue" | "rules"> & {
    // What the holdout's held-out units are served, repaired and checked
    // wherever the other values are; null clears the holdout.
    holdout: FeatureInterface["holdout"] | null;
  }
>;

export class FeatureValueError extends BadRequestError {}

// Match stored values by rule/variation identity, so copying a snapshot or
// editing targeting does not repair (or reject) unrelated legacy values.
export function mapChangedFeatureValues<T extends FeatureValues>(
  values: T,
  // `sparseBase`: for a rule's sparse patch, the default value it's merged onto.
  transform: (
    value: string,
    label: string,
    sparseBase: string | null,
  ) => string,
  previous?: FeatureValues,
  // The default value sparse patches are merged onto.
  sparseBase?: string,
): T {
  const baseMoved =
    sparseBase !== undefined &&
    previous?.defaultValue !== undefined &&
    sparseBase !== previous.defaultValue;
  const previousRules = new Map(
    (previous?.rules ?? []).filter(Boolean).map((rule) => [rule.id, rule]),
  );
  const mapValue = (
    value: string,
    oldValue: string | undefined,
    label: string,
    sparse = false,
  ) =>
    typeof value === "string" && value === oldValue
      ? value
      : transform(value, label, sparse ? (sparseBase ?? null) : null);
  const mapRule = (rule: FeatureRule, index: number): FeatureRule => {
    const stored = rule.id ? previousRules.get(rule.id) : undefined;
    previousRules.delete(rule.id);
    const sparse = isSparseRule(rule);
    // A value means something else once its rule's sparse flag changes, and
    // a sparse one once the default it's merged onto does.
    const prior =
      stored?.type === rule.type &&
      isSparseRule(stored) === sparse &&
      !(sparse && baseMoved)
        ? stored
        : undefined;
    const label = `Rule #${index + 1}`;
    switch (rule.type) {
      case "force":
      case "rollout":
        return {
          ...rule,
          value: mapValue(
            rule.value,
            prior && "value" in prior ? prior.value : undefined,
            label,
            sparse,
          ),
        };
      case "experiment":
        if (!rule.values) return rule;
        return {
          ...rule,
          values: (rule.values ?? []).map((variation, i) => ({
            ...variation,
            value: mapValue(
              variation.value,
              prior?.type === "experiment"
                ? prior.values?.[i]?.value
                : undefined,
              `${label} variation #${i + 1}`,
            ),
          })),
        };
      case "experiment-ref":
      case "contextual-bandit-ref": {
        if (!rule.variations) return rule;
        const priorVariations = new Map(
          (prior && "variations" in prior ? (prior.variations ?? []) : []).map(
            (variation) => [variation.variationId, variation.value],
          ),
        );
        return {
          ...rule,
          variations: (rule.variations ?? []).map((variation, i) => {
            const priorValue = priorVariations.get(variation.variationId);
            priorVariations.delete(variation.variationId);
            return {
              ...variation,
              value: mapValue(
                variation.value,
                priorValue,
                `${label} variation #${i + 1}`,
                sparse,
              ),
            };
          }),
        };
      }
      case "safe-rollout":
        return {
          ...rule,
          controlValue: mapValue(
            rule.controlValue,
            prior?.type === "safe-rollout" ? prior.controlValue : undefined,
            `${label} control value`,
          ),
          variationValue: mapValue(
            rule.variationValue,
            prior?.type === "safe-rollout" ? prior.variationValue : undefined,
            `${label} variation value`,
          ),
        };
      default:
        // Older nodes may encounter a rule type written by a newer node.
        return rule;
    }
  };

  return {
    ...values,
    ...(values.defaultValue !== undefined
      ? {
          defaultValue: mapValue(
            values.defaultValue,
            previous?.defaultValue,
            "Default value",
          ),
        }
      : {}),
    ...(values.rules !== undefined
      ? {
          rules: values.rules
            .filter((rule) => rule !== null && typeof rule === "object")
            .map(mapRule),
        }
      : {}),
    ...(values.holdout
      ? {
          holdout: {
            ...values.holdout,
            value: mapValue(
              values.holdout.value,
              previous?.holdout?.value,
              "Holdout value",
            ),
          },
        }
      : {}),
  };
}

function normalizeJSONValue(value: string, label: string): string {
  if (typeof value !== "string") {
    throw new FeatureValueError(`${label}: A JSON value is required.`);
  }
  try {
    return validateFeatureValue({ valueType: "json" }, value, label);
  } catch (e) {
    throw new FeatureValueError(e instanceof Error ? e.message : String(e));
  }
}

function normalizeStoredJSONValue(value: string, label: string): string {
  try {
    return normalizeJSONValue(value, label);
  } catch (e) {
    if (!(e instanceof FeatureValueError)) throw e;
    return value;
  }
}

export function normalizeFeatureJSONValues<T extends FeatureValues>(
  feature: Pick<FeatureInterface, "valueType">,
  values: T,
  previous?: FeatureValues,
): T {
  if (feature.valueType !== "json") return values;
  return mapChangedFeatureValues(values, normalizeJSONValue, previous);
}

// Published snapshots become merge bases, so retain the same repairs as the live write.
export function getFeatureRevisionValueUpdatesForPublish(
  feature: Pick<FeatureInterface, "valueType"> & FeatureValues,
  revision: Pick<
    FeatureRevisionInterface,
    "metadata" | "defaultValue" | "rules"
  >,
): FeatureValues {
  const valueType = revision.metadata?.valueType ?? feature.valueType;
  if (valueType !== "json") return {};
  // Validate the merged values at the publish gate; a stale snapshot can also
  // carry legacy values that the merge leaves behind in favor of newer live ones.
  const normalized = mapChangedFeatureValues(
    { defaultValue: revision.defaultValue, rules: revision.rules },
    normalizeStoredJSONValue,
    valueType === feature.valueType ? feature : undefined,
  );
  return {
    ...(normalized.defaultValue !== revision.defaultValue
      ? { defaultValue: normalized.defaultValue }
      : {}),
    ...(!isEqual(normalized.rules, revision.rules)
      ? { rules: normalized.rules }
      : {}),
  };
}

// Only for reconciling an already-persisted live revision. Keep unrecoverable
// legacy values, and recognize repairs made when an older draft was published.
export function getFeatureValuesForDriftRepair<T extends FeatureValues>(
  feature: Pick<FeatureInterface, "valueType"> & FeatureValues,
  live: T,
): T {
  if (feature.valueType !== "json") return live;
  return mapChangedFeatureValues(live, normalizeStoredJSONValue, feature);
}
