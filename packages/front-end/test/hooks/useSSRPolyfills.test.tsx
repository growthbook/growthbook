import { ReactNode, useContext } from "react";
import { renderHook } from "@testing-library/react";
import { ExperimentReportSSRData } from "shared/types/report";
import { OrganizationSettings } from "shared/types/organization";
import useSSRPolyfills from "@/hooks/useSSRPolyfills";
import { UserContext } from "@/services/UserContext";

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
  },
};

function LoggedIn({
  settings,
  children,
}: {
  settings: OrganizationSettings;
  children: ReactNode;
}) {
  const loggedOut = useContext(UserContext);
  return (
    <UserContext.Provider
      value={{
        ...loggedOut,
        userId: "u_1",
        organization: { id: "org_viewer", settings },
        settings,
      }}
    >
      {children}
    </UserContext.Provider>
  );
}

function renderStatsSettings(viewerSettings?: OrganizationSettings) {
  const { result } = renderHook(
    () => {
      const polyfills = useSSRPolyfills(ssrData);
      return {
        currency: polyfills.useCurrency(),
        pValueThreshold: polyfills.usePValueThreshold(undefined),
        ciUpper: polyfills.useConfidenceLevels(undefined).ciUpper,
        settingsCurrency: polyfills.useOrgSettings().displayCurrency,
      };
    },
    viewerSettings && {
      wrapper: ({ children }: { children: ReactNode }) => (
        <LoggedIn settings={viewerSettings}>{children}</LoggedIn>
      ),
    },
  );
  return result.current;
}

describe("useSSRPolyfills", () => {
  it("gives a logged-out viewer the sharing organization's settings", () => {
    expect(renderStatsSettings()).toEqual({
      currency: "EUR",
      pValueThreshold: 0.01,
      ciUpper: 0.99,
      settingsCurrency: "EUR",
    });
  });

  it("gives a logged-in viewer their own organization's settings", () => {
    expect(
      renderStatsSettings({
        displayCurrency: "GBP",
        pValueThreshold: 0.1,
        confidenceLevel: 0.9,
      }),
    ).toEqual({
      currency: "GBP",
      pValueThreshold: 0.1,
      ciUpper: 0.9,
      settingsCurrency: "GBP",
    });
  });
});
