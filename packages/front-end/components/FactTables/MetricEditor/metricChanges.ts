import { createContext, useContext } from "react";
import cloneDeep from "lodash/cloneDeep";
import get from "lodash/get";
import set from "lodash/set";
import { isEmptyInlineFilterPlaceholder } from "shared/experiments";
import { sameCanonicalValue } from "shared/util";
import { CreateFactMetricFormProps } from "@/services/metrics";

type FormValues = CreateFactMetricFormProps;

export type MetricChange = {
  id: string;
  label: string;
  // Form paths, restored together on discard.
  paths: string[];
};

// The form's values as compared for changes: a plain copy without the
// unfilled inline-filter prompts the editor adds on its own.
export function comparableFormValues(values: FormValues): FormValues {
  return JSON.parse(
    JSON.stringify(values, (key, value) =>
      key === "rowFilters" && Array.isArray(value)
        ? value.filter((rf) => !isEmptyInlineFilterPlaceholder(rf))
        : value,
    ),
  );
}

type SavedFormValues = Omit<FormValues, "numerator"> & {
  numerator: FormValues["numerator"] | null;
};

// The values a save stores: only the settings the metric's type uses, not
// those a type the user switched away from left on the form.
export function savedFormValues(values: FormValues): SavedFormValues {
  const { metricType } = values;
  const usesSteps = metricType === "funnel" || metricType === "compound";
  return {
    ...values,
    ...(usesSteps ? { numerator: null, metricAutoSlices: [] } : {}),
    denominator: metricType === "ratio" ? values.denominator : null,
    quantileSettings:
      metricType === "quantile" ? values.quantileSettings : null,
    funnelSettings: metricType === "funnel" ? values.funnelSettings : null,
    compoundSettings:
      metricType === "compound" ? values.compoundSettings : null,
  };
}

export function pathsChanged(
  before: FormValues,
  after: FormValues,
  paths: string[],
) {
  const saved = [savedFormValues(before), savedFormValues(after)];
  return paths.some(
    (path) => !sameCanonicalValue(get(saved[0], path), get(saved[1], path)),
  );
}

const DEFINITION_PATHS = [
  "metricType",
  "datasource",
  "numerator",
  "denominator",
  "quantileSettings",
  "funnelSettings",
  "compoundSettings",
];
// What a new metric type may reset beside the definition. While the type is
// changed they're part of its change, so discarding it can't drop an edit the
// save bar listed apart.
const TYPE_RESET_PATHS = [
  "windowSettings",
  "cappingSettings",
  "lowerCappingSettings",
];
const WINDOW_PATHS = [
  "windowSettings.type",
  "windowSettings.windowValue",
  "windowSettings.windowUnit",
];
const DELAY_PATHS = ["windowSettings.delayValue", "windowSettings.delayUnit"];
// TYPE_RESET_PATHS as the settings that move whole.
const TYPE_RESET_SETTINGS = [
  WINDOW_PATHS,
  DELAY_PATHS,
  ["cappingSettings"],
  ["lowerCappingSettings"],
];
const OWN_PATHS = new Set([
  "name",
  "description",
  "tags",
  "projects",
  "owner",
  "metricAutoSlices",
  "windowSettings",
  ...DEFINITION_PATHS,
]);

// The form's edits by the part of the page they're made in, in page order.
// A new metric type rewrites the definition, so it's one change with it.
export function getMetricChanges(
  before: FormValues,
  after: FormValues,
): MetricChange[] {
  const typeChanged = before.metricType !== after.metricType;
  const definition: MetricChange[] = typeChanged
    ? [
        {
          id: "type",
          label: "Metric type",
          paths: [...DEFINITION_PATHS, ...TYPE_RESET_PATHS],
        },
      ]
    : after.metricType === "ratio"
      ? [
          {
            id: "numerator",
            label: "Numerator",
            paths: DEFINITION_PATHS.filter((p) => p !== "denominator"),
          },
          { id: "denominator", label: "Denominator", paths: ["denominator"] },
        ]
      : [{ id: "definition", label: "Definition", paths: DEFINITION_PATHS }];
  const advanced = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].filter(
    (key) =>
      !OWN_PATHS.has(key) && !(typeChanged && TYPE_RESET_PATHS.includes(key)),
  );
  const all: MetricChange[] = [
    { id: "name", label: "Name", paths: ["name"] },
    { id: "description", label: "Description", paths: ["description"] },
    { id: "tags", label: "Tags", paths: ["tags"] },
    { id: "projects", label: "Projects", paths: ["projects"] },
    { id: "owner", label: "Owner", paths: ["owner"] },
    ...definition,
    ...(typeChanged
      ? []
      : [{ id: "window", label: "Metric window", paths: WINDOW_PATHS }]),
    { id: "slices", label: "Auto Slices", paths: ["metricAutoSlices"] },
    {
      id: "advanced",
      label: "Advanced settings",
      paths: typeChanged ? advanced : [...advanced, ...DELAY_PATHS],
    },
  ];
  return all.filter((change) => pathsChanged(before, after, change.paths));
}

// A draft's own edits over the metric as it's saved now, so a teammate's later
// change to another setting survives the draft's save. Each setting moves
// whole, and the definition moves with its auto slices, since its fact tables
// belong to its data source and the slices to its fact table. Slices alone
// move only while that fact table is unchanged.
export function rebaseDraft(
  base: FormValues,
  draft: FormValues,
  current: FormValues,
): FormValues {
  const next = cloneDeep(current);
  const sameTable =
    current.datasource === base.datasource &&
    current.numerator?.factTableId === base.numerator?.factTableId;
  const paths = getMetricChanges(base, draft).flatMap((change) => {
    if (change.id === "slices") return sameTable ? change.paths : [];
    if (DEFINITION_PATHS.includes(change.paths[0])) {
      // Of what a type change may reset, only the settings it changed.
      const reset = change.id === "type" ? TYPE_RESET_SETTINGS : [];
      return [
        ...DEFINITION_PATHS,
        "metricAutoSlices",
        ...reset.filter((setting) => pathsChanged(base, draft, setting)).flat(),
      ];
    }
    if (change.id !== "advanced") return change.paths;
    const settings = change.paths
      .filter((path) => !DELAY_PATHS.includes(path))
      .map((path) => [path]);
    return [...settings, DELAY_PATHS]
      .filter((setting) => pathsChanged(base, draft, setting))
      .flat();
  });
  for (const path of new Set(paths)) {
    set(next, path, cloneDeep(get(draft, path)));
  }
  return next;
}

// Whether a field has an unsaved change. After a new metric type only the
// type is marked, not the definition fields it rewrote.
export function fieldChanged(
  before: FormValues,
  after: FormValues,
  paths: string[],
) {
  const typeChanged = before.metricType !== after.metricType;
  return pathsChanged(
    before,
    after,
    typeChanged
      ? paths.filter(
          (path) =>
            path === "metricType" ||
            !DEFINITION_PATHS.includes(path.split(".")[0]),
        )
      : paths,
  );
}

export const pickPaths = (from: object, paths: string[]) =>
  Object.fromEntries(paths.map((path) => [path, get(from, path)]));

// The values with the paths put back as they were in the baseline.
export function restorePaths<T extends object>(
  values: T,
  baseline: T,
  paths: string[],
): T {
  const next = cloneDeep(values);
  for (const path of paths) {
    set(next, path, cloneDeep(get(baseline, path)));
  }
  return next;
}

// Whether any of a field's form paths has an unsaved change.
const UnsavedChangesContext = createContext<(...paths: string[]) => boolean>(
  () => false,
);
export const UnsavedChangesProvider = UnsavedChangesContext.Provider;
export function useUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}
