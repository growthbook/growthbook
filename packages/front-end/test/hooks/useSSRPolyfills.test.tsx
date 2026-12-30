import { ReactNode, useContext } from "react";
import { renderHook } from "@testing-library/react";
import { ExperimentReportSSRData } from "shared/types/report";
import { OrganizationSettings } from "shared/types/organization";
import useSSRPolyfills from "@/hooks/useSSRPolyfills";
import { UserContext } from "@/services/UserContext";

const OWNING_ORG = "org_owner";

const ssrData: ExperimentReportSSRData = {
  metrics: {},
  metricGroups: [],
  factTables: {},
  projects: {},
  dimensions: [],
  settings: {
    displayCurrency: "EUR",
    pValueThreshold: 0.01,
    confidenceLevel: 0.99,
    metricDefaults: { minimumSampleSize: 500 },
  },
};

const viewerSettings: OrganizationSettings = {
  displayCurrency: "GBP",
  pValueThreshold: 0.1,
  confidenceLevel: 0.9,
  metricDefaults: { minimumSampleSize: 20 },
};

const sharedResult = {
  currency: "EUR",
  pValueThreshold: 0.01,
  ciUpper: 0.99,
  settingsCurrency: "EUR",
  minSampleSize: 500,
};

function LoggedIn({
  organizationId,
  children,
}: {
  organizationId: string;
  children: ReactNode;
}) {
  const loggedOut = useContext(UserContext);
  return (
    <UserContext.Provider
      value={{
        ...loggedOut,
        userId: "u_1",
        organization: { id: organizationId, settings: viewerSettings },
        settings: viewerSettings,
      }}
    >
      {children}
    </UserContext.Provider>
  );
}

function renderStatsSettings(viewerOrganizationId?: string) {
  const { result } = renderHook(
    () => {
      const polyfills = useSSRPolyfills(ssrData, OWNING_ORG);
      return {
        currency: polyfills.useCurrency(),
        pValueThreshold: polyfills.usePValueThreshold(undefined),
        ciUpper: polyfills.useConfidenceLevels(undefined).ciUpper,
        settingsCurrency: polyfills.useOrgSettings().displayCurrency,
        minSampleSize: polyfills
          .useOrganizationMetricDefaults()
          .getMinSampleSizeForMetric({}),
      };
    },
    viewerOrganizationId
      ? {
          wrapper: ({ children }: { children: ReactNode }) => (
            <LoggedIn organizationId={viewerOrganizationId}>
              {children}
            </LoggedIn>
          ),
        }
      : undefined,
  );
  return result.current;
}

describe("useSSRPolyfills", () => {
  it("gives a logged-out viewer the owning organization's settings", () => {
    expect(renderStatsSettings()).toEqual(sharedResult);
  });

  it("gives a member of another organization the owning organization's settings", () => {
    expect(renderStatsSettings("org_other")).toEqual(sharedResult);
  });

  it("gives a member of the owning organization their loaded settings", () => {
    expect(renderStatsSettings(OWNING_ORG)).toEqual({
      currency: "GBP",
      pValueThreshold: 0.1,
      ciUpper: 0.9,
      settingsCurrency: "GBP",
      minSampleSize: 20,
    });
  });
});
