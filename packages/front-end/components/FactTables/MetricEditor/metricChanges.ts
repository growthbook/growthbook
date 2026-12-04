import { createContext, useContext } from "react";
import cloneDeep from "lodash/cloneDeep";
import get from "lodash/get";
import isPlainObject from "lodash/isPlainObject";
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
const WINDOW_PATHS = [
  "windowSettings.type",
  "windowSettings.windowValue",
  "windowSettings.windowUnit",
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
  const definition: MetricChange[] =
    before.metricType !== after.metricType
      ? [{ id: "type", label: "Metric type", paths: DEFINITION_PATHS }]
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
  ].filter((key) => !OWN_PATHS.has(key));
  const all: MetricChange[] = [
    { id: "name", label: "Name", paths: ["name"] },
    { id: "description", label: "Description", paths: ["description"] },
    { id: "tags", label: "Tags", paths: ["tags"] },
    { id: "projects", label: "Projects", paths: ["projects"] },
    { id: "owner", label: "Owner", paths: ["owner"] },
    ...definition,
    { id: "window", label: "Metric window", paths: WINDOW_PATHS },
    { id: "slices", label: "Auto Slices", paths: ["metricAutoSlices"] },
    {
      id: "advanced",
      label: "Advanced settings",
      paths: [
        ...advanced,
        "windowSettings.delayValue",
        "windowSettings.delayUnit",
      ],
    },
  ];
  return all.filter((change) => pathsChanged(before, after, change.paths));
}

// The deepest fields under a path that differ, so settings like the prior
// carry over one field at a time.
function changedLeaves(
  before: FormValues,
  after: FormValues,
  path: string,
): string[] {
  if (!pathsChanged(before, after, [path])) return [];
  const [a, b] = [get(before, path), get(after, path)];
  if (!isPlainObject(a) || !isPlainObject(b)) return [path];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
    changedLeaves(before, after, `${path}.${key}`),
  );
}

// A draft's own edits over the metric as it's saved now, so a teammate's later
// change to another field survives the draft's save. The definition moves as
// one, since its fact tables belong to its data source.
export function rebaseDraft(
  base: FormValues,
  draft: FormValues,
  current: FormValues,
): FormValues {
  const next = cloneDeep(current);
  const paths = getMetricChanges(base, draft).flatMap((change) =>
    DEFINITION_PATHS.includes(change.paths[0])
      ? DEFINITION_PATHS
      : change.paths.flatMap((path) => changedLeaves(base, draft, path)),
  );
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

// Whether any of a field's form paths has an unsaved change.
const UnsavedChangesContext = createContext<(...paths: string[]) => boolean>(
  () => false,
);
export const UnsavedChangesProvider = UnsavedChangesContext.Provider;
export function useUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}
