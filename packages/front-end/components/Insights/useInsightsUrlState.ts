import { ParsedUrlQuery } from "querystring";
import { useCallback, useMemo } from "react";
import { useRouter } from "next/router";
import {
  ExplorationDateRange,
  dateRangePredefined,
  lookbackUnit,
} from "shared/validators";

const DEFAULT_RANGE: ExplorationDateRange["predefined"] = "last90Days";

function oneOf<T extends string>(
  options: readonly T[],
  value: unknown,
): T | null {
  return options.includes(value as T) ? (value as T) : null;
}

function readString(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value ? value : null;
}

function readDate(value: string | string[] | undefined): string | null {
  const s = readString(value);
  return s && !isNaN(new Date(s).getTime()) ? s : null;
}

export function readDateRange(query: ParsedUrlQuery): ExplorationDateRange {
  const lookback = Number(readString(query.lookback));
  const startDate = readDate(query.start);
  const endDate = readDate(query.end);
  const predefined = oneOf(dateRangePredefined, query.range) ?? DEFAULT_RANGE;
  const incomplete =
    predefined === "customDateRange" && (!startDate || !endDate);
  return {
    predefined: incomplete ? DEFAULT_RANGE : predefined,
    startDate,
    endDate,
    lookbackValue: Number.isFinite(lookback) && lookback > 0 ? lookback : null,
    lookbackUnit: oneOf(lookbackUnit, query.unit),
  };
}

// Pins All Projects in a link, so the viewer's sidebar Project doesn't apply
const ALL_PROJECTS_PARAM = "all";

export function useInsightsUrlState() {
  const router = useRouter();
  const { query } = router;

  const metricId = readString(query.metric) ?? "";
  const projectParam = readString(query.project);
  // Null follows the sidebar's Project
  const project = projectParam === ALL_PROJECTS_PARAM ? "" : projectParam;
  const debias = query.debias !== "0";
  const { range, start, end, lookback, unit } = query;
  const dateRange = useMemo(
    () => readDateRange({ range, start, end, lookback, unit }),
    [range, start, end, lookback, unit],
  );

  const update = useCallback(
    (changes: Record<string, string | number | null | undefined>) => {
      // Read the live URL: the search box writes `q` outside this hook
      const params = new URLSearchParams(window.location.search);
      Object.entries(changes).forEach(([key, value]) => {
        if (value === null || value === undefined || value === "") {
          params.delete(key);
        } else {
          params.set(key, String(value));
        }
      });
      const search = params.toString();
      router.replace(
        router.pathname + (search ? `?${search}` : "") + window.location.hash,
        undefined,
        { shallow: true },
      );
    },
    [router],
  );

  const setMetricId = useCallback(
    (id: string) => update({ metric: id }),
    [update],
  );
  const setProject = useCallback(
    (id: string) => update({ project: id || ALL_PROJECTS_PARAM }),
    [update],
  );
  const setDebias = useCallback(
    (on: boolean) => update({ debias: on ? null : "0" }),
    [update],
  );
  const clearProject = useCallback(() => update({ project: null }), [update]);
  const setDateRange = useCallback(
    (next: ExplorationDateRange) =>
      update({
        range: next.predefined === DEFAULT_RANGE ? null : next.predefined,
        start: next.startDate,
        end: next.endDate,
        lookback: next.lookbackValue,
        unit: next.lookbackUnit,
      }),
    [update],
  );

  // The current view, with the Project it resolved to written into the link
  const getShareUrl = useCallback((resolvedProject: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("project", resolvedProject || ALL_PROJECTS_PARAM);
    return url.toString();
  }, []);

  return {
    ready: router.isReady,
    project,
    clearProject,
    getShareUrl,
    metricId,
    setMetricId,
    setProject,
    debias,
    setDebias,
    dateRange,
    setDateRange,
  };
}
