import { useCallback, useMemo } from "react";
import {
  DEFAULT_CONFIDENCE_LEVEL,
  DEFAULT_P_VALUE_THRESHOLD,
} from "shared/constants";
import { ExperimentReportSSRData } from "shared/types/report";
import { ExperimentMetricDefinition } from "shared/experiments";
import { CommercialFeature } from "shared/enterprise";
import { MetricGroupInterface } from "shared/types/metric-groups";
import { FactTableDefinition } from "shared/types/fact-table";
import { DimensionInterface } from "shared/types/dimension";
import { ProjectInterface } from "shared/types/project";
import { getScopedSettings } from "shared/settings";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import useConfidenceLevels from "@/hooks/useConfidenceLevels";
import usePValueThreshold from "@/hooks/usePValueThreshold";
import { useCurrency } from "@/hooks/useCurrency";
import { supportedCurrencies } from "@/services/settings";
import {
  useOrganizationMetricDefaults,
  useMetricDefaultsFromSettings,
} from "@/hooks/useOrganizationMetricDefaults";

export interface SSRPolyfills {
  getExperimentMetricById: (id: string) => null | ExperimentMetricDefinition;
  metricGroups: MetricGroupInterface[];
  getMetricGroupById: (id: string) => null | MetricGroupInterface;
  getFactTableById: (id: string) => null | FactTableDefinition;
  useOrgSettings: typeof useOrgSettings;
  getProjectById: (id: string) => null | ProjectInterface;
  useCurrency: typeof useCurrency;
  usePValueThreshold: typeof usePValueThreshold;
  useConfidenceLevels: typeof useConfidenceLevels;
  useOrganizationMetricDefaults: typeof useOrganizationMetricDefaults;
  dimensions: DimensionInterface[];
  getDimensionById: (id: string) => null | DimensionInterface;
  hasCommercialFeature: (feature: CommercialFeature) => boolean;
}

export default function useSSRPolyfills(
  ssrData: ExperimentReportSSRData | null,
  owningOrganizationId: string | undefined,
): SSRPolyfills {
  const {
    getExperimentMetricById,
    getMetricGroupById,
    getFactTableById,
    metricGroups,
    dimensions,
    getDimensionById,
    getProjectById,
  } = useDefinitions();

  const { organization: userOrganization } = useUser();
  const isOwningOrgMember =
    !!userOrganization?.id && userOrganization.id === owningOrganizationId;

  const getExperimentMetricByIdSSR = useCallback(
    (metricId: string) =>
      getExperimentMetricById(metricId) || ssrData?.metrics?.[metricId] || null,
    [getExperimentMetricById, ssrData?.metrics],
  );
  const metricGroupsSSR = useMemo(
    () => [...metricGroups, ...(ssrData?.metricGroups ?? [])],
    [metricGroups, ssrData?.metricGroups],
  );
  const getMetricGroupByIdSSR = useCallback(
    (metricGroupId: string) =>
      getMetricGroupById(metricGroupId) ||
      metricGroupsSSR.find((g) => g.id === metricGroupId) ||
      null,
    [getMetricGroupById, metricGroupsSSR],
  );
  const getFactTableByIdSSR = useCallback(
    (id: string) => getFactTableById(id) || ssrData?.factTables?.[id] || null,
    [getFactTableById, ssrData?.factTables],
  );

  const useOrgSettingsSSR = () => {
    const orgSettings = useOrgSettings();
    return isOwningOrgMember ? orgSettings : ssrData?.settings || {};
  };
  const getProjectByIdSSR = useCallback(
    (id: string) => getProjectById(id) || ssrData?.projects?.[id] || null,
    [getProjectById, ssrData?.projects],
  );
  const useCurrencySSR = () => {
    const currency = useCurrency();
    if (isOwningOrgMember) return currency;
    return (ssrData?.settings?.displayCurrency ?? "") in supportedCurrencies
      ? (ssrData?.settings?.displayCurrency ?? "USD")
      : "USD";
  };
  const usePValueThresholdSSR = (projectId: string | undefined) => {
    const pValueThreshold = usePValueThreshold(projectId);
    if (isOwningOrgMember) return pValueThreshold;
    const project =
      projectId && projectId.length > 0
        ? (getProjectByIdSSR(projectId) ?? undefined)
        : undefined;
    const { settings } = getScopedSettings({
      organization: { settings: ssrData?.settings || {} },
      project,
    });
    return settings.pValueThreshold.value || DEFAULT_P_VALUE_THRESHOLD;
  };
  const useConfidenceLevelsSSR = (projectId: string | undefined) => {
    const confidenceLevels = useConfidenceLevels(projectId);
    if (isOwningOrgMember) return confidenceLevels;
    const project =
      projectId && projectId.length > 0
        ? (getProjectByIdSSR(projectId) ?? undefined)
        : undefined;
    const { settings } = getScopedSettings({
      organization: { settings: ssrData?.settings || {} },
      project,
    });
    const ciUpper = settings.confidenceLevel.value || DEFAULT_CONFIDENCE_LEVEL;
    return {
      ciUpper,
      ciLower: 1 - ciUpper,
      // toFixed(4) keeps thresholds like 97.5% from rounding to 98%.
      ciUpperDisplay: Number((ciUpper * 100).toFixed(4)) + "%",
      ciLowerDisplay: Number(((1 - ciUpper) * 100).toFixed(4)) + "%",
    };
  };
  const useOrganizationMetricDefaultsSSR = () => {
    const organizationMetricDefaults = useOrganizationMetricDefaults();
    const sharedMetricDefaults = useMetricDefaultsFromSettings(
      ssrData?.settings,
    );
    return isOwningOrgMember
      ? organizationMetricDefaults
      : sharedMetricDefaults;
  };

  const dimensionsSSR = useMemo(
    () => [...dimensions, ...(ssrData?.dimensions ?? [])],
    [dimensions, ssrData?.dimensions],
  );
  const getDimensionByIdSSR = useCallback(
    (id: string) =>
      getDimensionById(id) || dimensionsSSR.find((d) => d.id === id) || null,
    [getDimensionById, dimensionsSSR],
  );

  const ssrCommercialFeatures = useMemo(
    () => new Set(ssrData?.commercialFeatures ?? []),
    [ssrData?.commercialFeatures],
  );
  const hasCommercialFeatureSSR = useCallback(
    (feature: CommercialFeature) => ssrCommercialFeatures.has(feature),
    [ssrCommercialFeatures],
  );

  return {
    getExperimentMetricById: getExperimentMetricByIdSSR,
    metricGroups: metricGroupsSSR,
    getMetricGroupById: getMetricGroupByIdSSR,
    getFactTableById: getFactTableByIdSSR,
    useOrgSettings: useOrgSettingsSSR,
    getProjectById: getProjectByIdSSR,
    useCurrency: useCurrencySSR,
    usePValueThreshold: usePValueThresholdSSR,
    useConfidenceLevels: useConfidenceLevelsSSR,
    useOrganizationMetricDefaults: useOrganizationMetricDefaultsSSR,
    dimensions: dimensionsSSR,
    getDimensionById: getDimensionByIdSSR,
    hasCommercialFeature: hasCommercialFeatureSSR,
  };
}
