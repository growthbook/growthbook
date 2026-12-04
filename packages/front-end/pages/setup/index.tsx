import { useEffect, useState } from "react";
import {
  CreateSDKConnectionParams,
  SDKConnectionInterface,
  SDKLanguage,
} from "shared/types/sdk-connection";
import { getLatestSDKVersion, getSDKCapabilities } from "shared/sdk-versioning";
import { ProjectInterface } from "shared/types/project";
import { Environment } from "shared/types/organization";
import { useForm } from "react-hook-form";
import { useRouter } from "next/router";
import { v4 as uuidv4 } from "uuid";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretRight } from "react-icons/pi";
import { useUser } from "@/services/UserContext";
import track from "@/services/track";
import { useAuth } from "@/services/auth";
import VerifyConnectionPage from "@/components/InitialSetup/VerifyConnectionPage";
import PageHead from "@/components/Layout/PageHead";
import SetupCompletedPage from "@/components/InitialSetup/SetupCompletedPage";
import {
  getConnectionLanguageFilter,
  LanguageFilter,
  languageMapping,
} from "@/components/Features/SDKConnections/SDKLanguageLogo";
import { useEnvironments } from "@/services/features";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDefinitions } from "@/services/DefinitionsContext";
import useSDKConnections from "@/hooks/useSDKConnections";
import SDKLanguageSelector from "@/components/Features/SDKConnections/SDKLanguageSelector";
import SetupAbandonedPage from "@/components/InitialSetup/SetupAbandonedPage";
import Callout from "@/ui/Callout";
import Button from "@/ui/Button";
import ErrorDisplay from "@/ui/ErrorDisplay";

export type SdkFormValues = {
  languages: SDKLanguage[];
  sdkVersion: string;
  environment: string;
};

export type ProjectApiResponse = {
  project: ProjectInterface;
};

const STEP_NAMES = ["Initiate Connection", "Verify Connection", ""];

export default function SetupFlow() {
  const [step, setStep] = useState(0);
  const router = useRouter();
  const exitHref =
    router.query.exitLocation === "features" ? "/features" : "/getstarted";

  const [connection, setConnection] = useState<null | string>(null);
  const [SDKConnectionModalOpen, setSDKConnectionModalOpen] = useState(false);
  const [skipped, setSkipped] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  // The events it sent as a paged modal, so setup funnels keep working.
  const [eventGroupUuid] = useState(uuidv4);
  useEffect(() => {
    track("modal-open", { type: "setup-growthbook", eventGroupUuid });
  }, [eventGroupUuid]);
  useEffect(() => {
    track("modal-page-change", {
      type: "setup-growthbook",
      eventGroupUuid,
      step: step + 1,
      steps: STEP_NAMES.length,
      pageName: STEP_NAMES[step],
    });
  }, [eventGroupUuid, step]);

  const { hasCommercialFeature } = useUser();
  const { apiCall } = useAuth();
  const { data: sdkConnectionData } = useSDKConnections();
  const { organization, refreshOrganization } = useUser();
  const { datasources, mutateDefinitions, project } = useDefinitions();
  const environments = useEnvironments();
  const [languageFilter, setLanguageFilter] = useState<LanguageFilter>(
    getConnectionLanguageFilter([]),
  );

  const sdkConnectionForm = useForm<SdkFormValues>({
    defaultValues: {
      languages: ["react"],
      sdkVersion: "",
      environment: "dev",
    },
  });

  // Start off user on the correct step depending on how much has already been set up
  useEffect(() => {
    if (!sdkConnectionData?.connections.length || connection) {
      return;
    }
    const firstConnection = sdkConnectionData.connections[0];
    setConnection(firstConnection.id);
    sdkConnectionForm.setValue("languages", firstConnection.languages);
    sdkConnectionForm.setValue("environment", firstConnection.environment);

    if (!firstConnection.connected) {
      setStep(1);
    } else if (firstConnection.connected) {
      setStep(2);
    }
  }, [sdkConnectionData, datasources, sdkConnectionForm, connection]);

  const permissionsUtil = usePermissionsUtil();

  const canUseSetupFlow =
    permissionsUtil.canCreateSDKConnection({
      projects: [project],
      environment: "production",
    }) &&
    permissionsUtil.canCreateEnvironment({
      projects: [project],
      id: "production",
    });

  if (!canUseSetupFlow) {
    return (
      <Callout status="warning" mt="5">
        You do not have permission to use this setup flow.
      </Callout>
    );
  }

  async function createConnection() {
    const value = sdkConnectionForm.getValues();

    // Create the selected environment if it doesn't exist
    if (environments.find((e) => e.id === value.environment) === undefined) {
      const newEnv: Environment = {
        id: value.environment,
        description: "",
        toggleOnList: true,
        defaultState: true,
        projects: [project],
      };
      await apiCall(`/environment`, {
        method: "POST",
        body: JSON.stringify({
          environment: newEnv,
        }),
      });
    }

    // Create a new SDK connection within the new project for the selected environment
    // Default to enabling encryption if the org has the feature and the SDK supports it

    const sdkCapabilities = getSDKCapabilities(value.languages[0]);

    const canUseSecureConnection =
      hasCommercialFeature("hash-secure-attributes") &&
      sdkCapabilities.includes("encryption");

    const languageLabel = languageMapping[value.languages[0]].label;

    const body: Omit<CreateSDKConnectionParams, "organization"> = {
      name: `${languageLabel} SDK Connection`,
      languages: value.languages,
      sdkVersion: getLatestSDKVersion(value.languages[0]),
      environment: value.environment,
      projects: project ? [project] : [],
      encryptPayload: canUseSecureConnection,
      hashSecureAttributes: canUseSecureConnection,
      includeExperimentNames: !canUseSecureConnection,
      includeDraftExperiments: false,
      includeVisualExperiments: false,
      includeRedirectExperiments: false,
      includeRuleIds: true,
      includeProjectIdInMetadata: false,
      includeCustomFieldsInMetadata: false,
      allowedCustomFieldsInMetadata: [],
      includeTagsInMetadata: false,
    };

    const res = await apiCall<{ connection: SDKConnectionInterface }>(
      `/sdk-connections`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
    setConnection(res.connection.id);
    track("Create SDK Connection", {
      source: "EssentialSetup",
      languages: value.languages,
      ciphered: canUseSecureConnection,
      environment: value.environment,
    });

    await refreshOrganization();
    await mutateDefinitions();
  }

  async function next() {
    if (step === 0) {
      if (!connection) await createConnection();
      setStep(1);
    } else {
      setSDKConnectionModalOpen(true);
    }
  }

  function skip() {
    setSkipped((prev) => new Set(prev).add(step));
    setStep((prev) => prev + 1);
  }

  return (
    <div className="container pagecontents pt-5" style={{ maxWidth: "1100px" }}>
      <PageHead breadcrumb={[{ display: "< Exit Setup", href: exitHref }]} />
      {step < 2 && (
        <h1 style={{ padding: "0px 65px" }}>
          Setup GrowthBook for {organization.name}
        </h1>
      )}
      <Box p="4" pt="5" mb={step < 2 ? "9" : "0"}>
        {error ? <ErrorDisplay error={error} mb="3" /> : null}
        {step === 0 ? (
          <div style={{ padding: "0px 49px" }}>
            <h2>Select your SDK Language</h2>
            <SDKLanguageSelector
              value={[sdkConnectionForm.watch("languages")[0]]}
              setValue={([language]) => {
                const version = getLatestSDKVersion(language);
                sdkConnectionForm.setValue("sdkVersion", version);
                sdkConnectionForm.setValue("languages", [language]);
              }}
              multiple={false}
              includeOther={false}
              languageFilter={languageFilter}
              setLanguageFilter={setLanguageFilter}
            />
          </div>
        ) : step === 1 ? (
          <VerifyConnectionPage
            connection={connection}
            showCheckConnectionModal={SDKConnectionModalOpen}
            closeCheckConnectionModal={() => setSDKConnectionModalOpen(false)}
            goToNextStep={() => {
              track("Finish Essential Setup", {
                source: "EssentialSetup",
                skippedSteps: skipped,
              });
              setStep((prev) => prev + 1);
            }}
            setSkipped={() => setSkipped((prev) => new Set(prev).add(step))}
          />
        ) : skipped.size > 0 ? (
          <SetupAbandonedPage exitHref={exitHref} />
        ) : (
          <SetupCompletedPage exitHref={exitHref} />
        )}
      </Box>
      {step < 2 && (
        // Fixed to the window's bottom, as the setup steps can run long.
        <div
          style={{
            position: "fixed",
            left: 0,
            bottom: 0,
            width: "100%",
            padding: "var(--space-3) 0",
            borderTop: "1px solid var(--gray-a5)",
            backgroundColor: "var(--surface-background-color-alt)",
          }}
        >
          <Flex
            className="container pagecontents"
            justify="end"
            align="center"
            gap="3"
            style={{ maxWidth: 1100 }}
          >
            {step > 0 && (
              <Button variant="ghost" onClick={skip}>
                Skip
              </Button>
            )}
            <Button
              icon={<PiCaretRight />}
              iconPosition="right"
              setError={setError}
              onClick={next}
            >
              Next
            </Button>
          </Flex>
        </div>
      )}
    </div>
  );
}

SetupFlow.liteLayout = true;
