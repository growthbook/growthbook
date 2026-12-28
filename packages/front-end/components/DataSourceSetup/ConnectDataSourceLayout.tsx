import {
  ChangeEventHandler,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box, Flex, Grid, Separator } from "@radix-ui/themes";
import {
  PiArrowClockwise,
  PiCheck,
  PiCheckBold,
  PiXBold,
} from "react-icons/pi";
import isEqual from "lodash/isEqual";
import {
  DataSourceInterfaceWithParams,
  DataSourceType,
  SchemaFormat,
} from "shared/types/datasource";
import { EventForwarderSinkType } from "shared/types/event-forwarder";
import {
  EventForwarderWarehouseArea,
  EventForwarderWarehouseRegion,
  getGrowthBookRegionForWarehouseRegion,
  listEventForwarderWarehouseRegions,
} from "shared/util";
import {
  getDemoDatasourceProjectIdForOrganization,
  isSampleDatasource,
} from "shared/demo-datasource";
import { SnowflakeConnectionParams } from "shared/types/integrations/snowflake";
import { isTestableDataSourceType } from "shared/validators";
import ConnectionSettings from "@/components/Settings/ConnectionSettings";
import EditSchemaOptions from "@/components/Settings/EditSchemaOptions";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import {
  DataRegion,
  DEFAULT_DATA_REGION,
  getDataRegionLabel,
  useDataRegionOptions,
} from "@/services/dataRegions";
import {
  applyGoogleAnalytics4Settings,
  GA4_EXPOSURE_QUERY_ID,
  getGA4DatasetName,
} from "@/services/datasources";
import { dataSourceConnections } from "@/services/eventSchema";
import {
  GA4_EVENTS_TEMPLATE,
  createGA4EventsFactTable,
  getAllowedNewFactTableProjects,
} from "@/services/factTables";
import track from "@/services/track";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import { Select, SelectItem } from "@/ui/Select";
import SelectField from "@/components/Forms/SelectField";
import Text from "@/ui/Text";
import TextField from "@/ui/TextField";
import { useEventForwarderAccessTest } from "@/components/Settings/useEventForwarderAccessTest";
import { KeyPairGenerator } from "@/components/Settings/SnowflakeForm";
import { buildEventForwarderConnectDraft } from "./buildEventForwarderConnectDraft";
import DataSourceProjectScope from "./DataSourceProjectScope";
import {
  hasGeneratedPassword,
  withGeneratedSnowflakeKey,
} from "./connectDataSourceHelpers";
import DataSourceTypeIcon from "./DataSourceTypeIcon";
import DataSourceConnectInstructions, {
  ConnectSetupKind,
} from "./DataSourceConnectInstructions";
import EventForwarderDestinationFields, {
  EventForwarderAllTakenCallout,
  EventForwarderEnvironmentField,
  defaultEventForwarderDestination,
  eventDestinationEntryHint,
  eventDestinationWithConnectionSchema,
  eventForwarderDestinationFromDatasource,
  useEventForwarderAllTakenBy,
  useEventForwarderEnvironmentRequired,
} from "./EventForwarderDestinationFields";
import {
  generateSnowflakeKeyPair,
  SnowflakeKeyPair,
} from "./generateSnowflakeKeyPair";
import { hasConnectionTestInputs } from "./hasConnectionTestInputs";
import { overallTestStatus, TestStatus } from "./overallTestStatus";

function isEventForwarderSink(
  type: DataSourceType | undefined,
): type is EventForwarderSinkType {
  return type === "bigquery" || type === "snowflake" || type === "databricks";
}

function ingestorForRegion(region: DataRegion): string {
  return region === "eu-west-1" ? "EU ingestor" : "US ingestor";
}

function warehouseRegionHelp(sinkType: EventForwarderSinkType): string {
  switch (sinkType) {
    case "bigquery":
      return "Open the dataset in the BigQuery console. Location is under Dataset info.";
    case "snowflake":
      return "The region is in your Snowflake account URL, or run SELECT CURRENT_REGION().";
    case "databricks":
      return "Open Workspaces in the Databricks account console. The region is listed for your workspace.";
  }
}

export type ConnectDataSourceLayoutProps = {
  mode: "create" | "edit";
  initial: Partial<DataSourceInterfaceWithParams>;
  setup?: ConnectSetupKind;
  schemaFormat?: SchemaFormat;
  // The processing region chosen in Event Forwarder setup. Edit mode reads
  // the saved config instead.
  eventForwarderRegion?: DataRegion | null;
  source: string;
  onCancel: () => void;
  onSuccess: (
    id: string,
    options: { googleAnalytics4: boolean },
  ) => Promise<void>;
};

export default function ConnectDataSourceLayout({
  mode,
  initial,
  setup = "custom",
  schemaFormat = "custom",
  eventForwarderRegion: eventForwarderRegionOverride = null,
  source,
  onCancel,
  onSuccess,
}: ConnectDataSourceLayoutProps) {
  const existing = mode === "edit";
  // Destination and region are chosen once, at create. Edit changes credentials.
  const checksWrite = !existing && setup === "event_forwarder";
  const {
    mutateDefinitions,
    ready: definitionsReady,
    projects: orgProjects,
    project,
    eventForwarderEnvironments,
  } = useDefinitions();
  const { apiCall, orgId } = useAuth();
  const permissionsUtil = usePermissionsUtil();

  const [datasource, setDatasource] =
    useState<Partial<DataSourceInterfaceWithParams>>(initial);
  const [snowflakeKeyPair, setSnowflakeKeyPair] =
    useState<SnowflakeKeyPair | null>(null);
  // Create mode generates a key as the page loads. Edit keeps whatever was saved.
  const [keyPairAutoGenerate, setKeyPairAutoGenerate] = useState<
    "idle" | "pending" | "failed"
  >(!existing && initial.type === "snowflake" ? "pending" : "idle");
  const [dirty, setDirty] = useState(false);
  // False until the user picks a scope. Before that, All Projects is the
  // default when they can create one there, and every Project they can
  // create in otherwise.
  const [projectsTouched, setProjectsTouched] = useState(false);
  const [limitOverride, setLimitOverride] = useState(false);
  const [paramsDirty, setParamsDirty] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [readStatus, setReadStatus] = useState<TestStatus>("idle");
  const [writeStatus, setWriteStatus] = useState<TestStatus>("idle");
  const [readMessage, setReadMessage] = useState<string | null>(null);
  const [writeMessage, setWriteMessage] = useState<string | null>(null);
  // GA4 exports the last connection test found, and whether to set one up.
  const [ga4Exports, setGA4Exports] = useState<string[]>([]);
  const [ga4Table, setGA4Table] = useState<string | null>(null);
  const [ga4Enabled, setGA4Enabled] = useState(true);
  const [eventDestinationDraft, setEventDestination] = useState(() =>
    defaultEventForwarderDestination(initial.type || "bigquery"),
  );
  // Set once the user types in the destination location, so a later schema
  // change does not replace what they entered.
  const [destinationLocationEdited, setDestinationLocationEdited] =
    useState(false);
  const snowflakeSchema =
    datasource.type === "snowflake"
      ? ((datasource.params as Partial<SnowflakeConnectionParams> | undefined)
          ?.schema ?? "")
      : null;
  const eventDestination = eventDestinationWithConnectionSchema(
    eventDestinationDraft,
    snowflakeSchema,
    destinationLocationEdited,
  );
  const [saving, setSaving] = useState(false);
  const [resolvedRegion, setResolvedRegion] = useState<DataRegion | null>(null);
  const [regionChoiceRequired, setRegionChoiceRequired] = useState(false);
  const [regionBlockedMessage, setRegionBlockedMessage] = useState<
    string | null
  >(null);
  const [detectedWarehouseRegionId, setDetectedWarehouseRegionId] = useState<
    string | null
  >(null);
  const [manualWarehouseRegionId, setManualWarehouseRegionId] = useState("");
  const [detectingRegion, setDetectingRegion] = useState(false);
  const dataRegionOptions = useDataRegionOptions();
  // Incremented whenever the connection a test would cover changes, so an
  // earlier response cannot approve what it never saw.
  const testRunRef = useRef(0);
  const saveMessageRef = useRef<HTMLDivElement>(null);

  const clearDetectedRegion = () => {
    setResolvedRegion(null);
    setRegionChoiceRequired(false);
    setRegionBlockedMessage(null);
    setDetectedWarehouseRegionId(null);
    setManualWarehouseRegionId("");
    setDetectingRegion(false);
  };

  const resetTest = useCallback(() => {
    testRunRef.current += 1;
    setReadStatus("idle");
    setWriteStatus("idle");
    setReadMessage(null);
    setWriteMessage(null);
    setGA4Exports([]);
    setGA4Table(null);
    setResolvedRegion(null);
    setRegionChoiceRequired(false);
    setRegionBlockedMessage(null);
    setDetectedWarehouseRegionId(null);
    setManualWarehouseRegionId("");
    setDetectingRegion(false);
  }, []);

  // Saved Event Forwarder configs predating the region field are us-east-1.
  const savedEventForwarderRegion =
    eventForwarderRegionOverride ??
    (initial.eventForwarderConfig
      ? (initial.eventForwarderConfig.region ?? DEFAULT_DATA_REGION)
      : null);
  const eventForwarderRegion = checksWrite
    ? resolvedRegion
    : savedEventForwarderRegion;
  const environmentRequired =
    useEventForwarderEnvironmentRequired(eventForwarderRegion);
  // Another forwarder receives every environment in this region
  const eventForwarderAllTakenBy = useEventForwarderAllTakenBy(
    checksWrite ? eventForwarderRegion : null,
  );
  const sinkType = isEventForwarderSink(datasource.type)
    ? datasource.type
    : null;
  const allowedRegions = useMemo(
    () => new Set(dataRegionOptions.map((option) => option.value)),
    [dataRegionOptions],
  );
  const warehouseRegions = useMemo(() => {
    if (!sinkType) return [];
    return listEventForwarderWarehouseRegions(sinkType).filter((region) =>
      allowedRegions.has(region.growthBookRegion),
    );
  }, [sinkType, allowedRegions]);
  const regionsByArea = useMemo(() => {
    const groups: {
      area: EventForwarderWarehouseArea;
      regions: EventForwarderWarehouseRegion[];
    }[] = [];
    for (const region of warehouseRegions) {
      const group = groups.find((item) => item.area === region.area);
      if (group) {
        group.regions.push(region);
      } else {
        groups.push({ area: region.area, regions: [region] });
      }
    }
    return groups;
  }, [warehouseRegions]);
  const regionOptions = useMemo(
    () =>
      regionsByArea.map((group) => ({
        label: group.area,
        options: group.regions.map((region) => ({
          value: region.id,
          label: `${region.cloud} ${region.label}${
            region.id === detectedWarehouseRegionId ? " (detected)" : ""
          }`,
        })),
      })),
    [regionsByArea, detectedWarehouseRegionId],
  );

  // Drops a picked environment the region already forwards (that one, or all)
  const resolveRegion = (region: DataRegion | null) => {
    setResolvedRegion(region);
    if (!region) return;
    const inRegion = eventForwarderEnvironments.filter(
      (e) => e.region === region,
    );
    setEventDestination((current) =>
      current.environment &&
      inRegion.some(
        (e) => !e.environment || e.environment === current.environment,
      )
        ? { ...current, environment: "" }
        : current,
    );
  };

  const chooseManualRegion = (id: string) => {
    setManualWarehouseRegionId(id);
    setRegionBlockedMessage(null);
    if (!sinkType) {
      setResolvedRegion(null);
      return;
    }
    const mapped = getGrowthBookRegionForWarehouseRegion(sinkType, id);
    resolveRegion(mapped && allowedRegions.has(mapped) ? mapped : null);
  };

  useEffect(() => {
    track("View Datasource Connect Page", {
      source,
      mode,
      type: initial.type,
      setup,
    });
  }, [source, mode, initial.type, setup]);

  useEffect(() => {
    if (!saveError && !saveWarning) return;
    saveMessageRef.current?.scrollIntoView({ block: "nearest" });
  }, [saveError, saveWarning]);

  useEffect(() => {
    if (existing || initial.type !== "snowflake") return;
    let cancelled = false;
    void (async () => {
      const keyPair = await generateSnowflakeKeyPair();
      if (cancelled) return;
      if (!keyPair) {
        setKeyPairAutoGenerate("failed");
        return;
      }
      setSnowflakeKeyPair(keyPair);
    })();
    return () => {
      cancelled = true;
    };
  }, [existing, initial.type]);

  const demoProjectId = orgId
    ? getDemoDatasourceProjectIdForOrganization(orgId)
    : null;
  const projectChoices = useMemo(
    () =>
      orgProjects
        .filter((project) => project.id !== demoProjectId)
        .map((project) => ({
          id: project.id,
          name: project.name,
          canCreate: permissionsUtil.canCreateDataSource({
            projects: [project.id],
            type: datasource.type,
          }),
        })),
    [orgProjects, demoProjectId, permissionsUtil, datasource.type],
  );
  // Empty projects means All Projects. Otherwise the Data Source starts in
  // each Project this user can create one in.
  const canCreateForAllProjects =
    !!datasource.type &&
    permissionsUtil.canCreateDataSource({
      projects: [],
      type: datasource.type,
    });
  const creatableProjectKey = projectChoices
    .filter((project) => project.canCreate)
    .map((project) => project.id)
    .join("\0");
  const creatableProjectIds = useMemo(
    () => (creatableProjectKey ? creatableProjectKey.split("\0") : []),
    [creatableProjectKey],
  );
  const limitToProjects = projectsTouched
    ? limitOverride
    : !canCreateForAllProjects;
  const selectedProjectIds = limitToProjects
    ? projectsTouched
      ? (datasource.projects ?? [])
      : creatableProjectIds
    : [];

  useEffect(() => {
    if (!dirty) {
      setDatasource((current) => {
        const next = withGeneratedSnowflakeKey(initial, snowflakeKeyPair);
        if (existing) return next;
        return { ...next, projects: current.projects ?? [] };
      });
      setEventDestination(
        defaultEventForwarderDestination(initial.type || "bigquery"),
      );
      setDestinationLocationEdited(false);
      setParamsDirty(false);
      resetTest();
    }
  }, [initial, dirty, resetTest, snowflakeKeyPair, existing]);

  useEffect(() => {
    if (existing || !definitionsReady || projectsTouched) return;
    const ids = canCreateForAllProjects ? [] : creatableProjectIds;
    setDatasource((current) =>
      isEqual(current.projects ?? [], ids)
        ? current
        : { ...current, projects: ids },
    );
  }, [
    existing,
    definitionsReady,
    projectsTouched,
    canCreateForAllProjects,
    creatableProjectIds,
  ]);

  // A key that arrives after the user has edited the form still fills an
  // empty private key, and never replaces a file they already uploaded.
  useEffect(() => {
    if (!snowflakeKeyPair) return;
    setDatasource((current) =>
      withGeneratedSnowflakeKey(current, snowflakeKeyPair),
    );
    // Stay on "Generating…" until the key is actually in the form.
    setKeyPairAutoGenerate((status) =>
      status === "pending" ? "idle" : status,
    );
  }, [snowflakeKeyPair]);

  const typeInfo = useMemo(
    () => dataSourceConnections.find((c) => c.type === datasource.type),
    [datasource.type],
  );

  const isSampleData = isSampleDatasource({
    datasourceId: initial.id,
    type: initial.type,
    host:
      initial.params && "host" in initial.params
        ? initial.params.host
        : undefined,
    projects: initial.projects,
    organizationId: orgId ?? undefined,
  });

  const updateDatasource = useCallback(
    (next: Partial<DataSourceInterfaceWithParams>) => {
      setDatasource(next);
      setDirty(true);
      // ConnectionSettings rebuilds `params` on every change, including
      // advanced settings, so compare by value. Only real connection changes
      // should invalidate the test and trigger a server-side re-test on save.
      if (!isEqual(next.params, datasource.params)) {
        setParamsDirty(true);
        resetTest();
      }
    },
    [datasource.params, resetTest],
  );

  const onChange: ChangeEventHandler<HTMLInputElement | HTMLTextAreaElement> = (
    e,
  ) => {
    updateDatasource({
      ...datasource,
      [e.target.name]: e.target.value,
    });
  };

  // Lives here rather than in the page so the form (private key) and the
  // instructions (public key) agree, and so the edit page can offer it when
  // moving off password auth.
  const usingGeneratedKey =
    snowflakeKeyPair !== null &&
    datasource.params !== undefined &&
    "privateKey" in datasource.params &&
    datasource.params.privateKey === snowflakeKeyPair.privateKey;
  const generateKeyPair = useCallback(async () => {
    const keyPair = await generateSnowflakeKeyPair();
    if (!keyPair) return false;
    setSnowflakeKeyPair(keyPair);
    // The generated key is unencrypted, so drop any passphrase left over
    // from an uploaded file.
    updateDatasource({
      ...datasource,
      params: {
        ...datasource.params,
        privateKey: keyPair.privateKey,
        privateKeyPassword: "",
      },
    } as Partial<DataSourceInterfaceWithParams>);
    return true;
  }, [datasource, updateDatasource]);
  const keyPairGenerator = useMemo(
    (): KeyPairGenerator | undefined =>
      datasource.type === "snowflake"
        ? {
            usingGenerated: usingGeneratedKey,
            generate: generateKeyPair,
            keyPairRequired: setup === "event_forwarder",
            auto:
              keyPairAutoGenerate === "idle" ? undefined : keyPairAutoGenerate,
          }
        : undefined,
    [
      datasource.type,
      usingGeneratedKey,
      generateKeyPair,
      setup,
      keyPairAutoGenerate,
    ],
  );
  const canTest =
    !!datasource.type &&
    isTestableDataSourceType(datasource.type) &&
    !isSampleData;
  const connectionDetailsReady = hasConnectionTestInputs(
    datasource.type,
    datasource.params,
    existing && !datasource.decryptionError,
  );
  const destinationReady =
    !checksWrite ||
    (!!eventDestination.location.trim() &&
      !!eventDestination.tablePrefix.trim() &&
      (datasource.type !== "databricks" ||
        !!eventDestination.zerobusEndpoint.trim()));
  const connectionInputsReady = connectionDetailsReady && destinationReady;
  const missingTestInputsHint = !connectionDetailsReady
    ? "Enter the connection details to test."
    : !destinationReady
      ? eventDestinationEntryHint(datasource.type, "test")
      : "";
  const eventForwarderDraft =
    checksWrite && datasource.type
      ? buildEventForwarderConnectDraft({
          type: datasource.type,
          params: datasource.params,
          destination: eventDestination,
          region: eventForwarderRegion,
        })
      : null;
  // The setup instructions' write-access grants must target the destination
  // the user actually chose: the live form value while it's still editable,
  // or the already-saved one once editing is restricted to credentials only.
  const instructionsEventDestination = checksWrite
    ? eventDestination
    : setup === "event_forwarder"
      ? eventForwarderDestinationFromDatasource(initial)
      : null;
  const { testEventForwarderAccess } = useEventForwarderAccessTest({
    existing: false,
    type: eventForwarderDraft?.sinkType ?? "bigquery",
    params: datasource.params,
    projects: datasource.projects,
    eventForwarderConfig: eventForwarderDraft,
  });
  const testStatus = overallTestStatus(readStatus, writeStatus, checksWrite);
  const updateEventDestination = (patch: Partial<typeof eventDestination>) => {
    if (patch.location !== undefined) setDestinationLocationEdited(true);
    setEventDestination((current) => ({ ...current, ...patch }));
    // The connection schema field is hidden for Snowflake Event Forwarder.
    // Keep it equal to the destination the user is actually writing to.
    if (
      checksWrite &&
      datasource.type === "snowflake" &&
      patch.location !== undefined &&
      datasource.params
    ) {
      updateDatasource({
        ...datasource,
        params: {
          ...datasource.params,
          schema: patch.location,
        },
      });
    }
    setDirty(true);
    resetTest();
  };

  const runTest = async () => {
    if (
      !canTest ||
      !connectionInputsReady ||
      !datasource.type ||
      !isTestableDataSourceType(datasource.type)
    ) {
      return;
    }
    const runId = (testRunRef.current += 1);
    setReadStatus("running");
    setWriteStatus("idle");
    setReadMessage(null);
    setWriteMessage(null);
    setGA4Exports([]);
    setGA4Table(null);
    setHasError(false);
    clearDetectedRegion();

    const fail = (message: string, access: "read" | "write") => {
      if (runId !== testRunRef.current) return;
      if (access === "read") {
        setReadStatus("failed");
        setReadMessage(message);
      } else {
        setWriteStatus("failed");
        setWriteMessage(message);
      }
      setHasError(true);
      track("Data Source Connection Test Failed", {
        source,
        mode,
        type: datasource.type,
        error: message.slice(0, 32),
      });
    };

    try {
      const res = await apiCall<{
        status: number;
        message?: string;
        ga4Exports?: string[];
      }>("/datasources/test-connection", {
        method: "POST",
        body: JSON.stringify({
          type: datasource.type,
          params: datasource.params || {},
          projects: datasource.projects,
          ...(existing && datasource.id ? { datasourceId: datasource.id } : {}),
          // An Event Forwarder sets up its own queries, so GA4 isn't offered.
          findGoogleAnalytics4Exports: !existing && !checksWrite,
        }),
      });
      if (res.status > 200) {
        throw new Error(res.message || "Unable to connect to the Data Source");
      }
      // Params changed while this test was in flight; its result is stale.
      if (runId !== testRunRef.current) return;
      setReadStatus("passed");
      setGA4Exports(res.ga4Exports ?? []);
      setGA4Table(res.ga4Exports?.[0] ?? null);
    } catch (e) {
      fail(
        e instanceof Error ? e.message : "Unable to connect to the Data Source",
        "read",
      );
      return;
    }

    if (!checksWrite) {
      track("Data Source Connection Test Passed", {
        source,
        mode,
        type: datasource.type,
      });
      return;
    }

    setWriteStatus("running");
    try {
      if (!eventForwarderDraft) {
        throw new Error(
          "Enter the event destination before testing write access.",
        );
      }
      await testEventForwarderAccess();
      if (runId !== testRunRef.current) return;
      setDetectingRegion(true);
      try {
        const detected = await apiCall<{
          status: number;
          warehouseRegionId: string | null;
          growthBookRegion: DataRegion | null;
        }>("/datasources/event-forwarder/detect-region", {
          method: "POST",
          body: JSON.stringify({
            type: datasource.type,
            params: datasource.params || {},
            projects: datasource.projects,
            location: eventDestination.location,
            zerobusEndpoint: eventDestination.zerobusEndpoint,
          }),
        });
        if (runId !== testRunRef.current) return;
        setDetectedWarehouseRegionId(detected.warehouseRegionId);
        setRegionChoiceRequired(true);
        const allowed = new Set(
          dataRegionOptions.map((option) => option.value),
        );
        if (
          detected.growthBookRegion &&
          allowed.has(detected.growthBookRegion)
        ) {
          setManualWarehouseRegionId(detected.warehouseRegionId ?? "");
          resolveRegion(detected.growthBookRegion);
        } else if (detected.growthBookRegion) {
          setRegionBlockedMessage(
            `This warehouse is in ${detected.warehouseRegionId}, which routes to GrowthBook's ${ingestorForRegion(detected.growthBookRegion)}. That ingestor is not enabled for this organization.`,
          );
        } else {
          setManualWarehouseRegionId("");
        }
      } catch {
        if (runId !== testRunRef.current) return;
        setRegionChoiceRequired(true);
      } finally {
        if (runId === testRunRef.current) setDetectingRegion(false);
      }
      setWriteStatus("passed");
      track("Data Source Connection Test Passed", {
        source,
        mode,
        type: datasource.type,
      });
    } catch (e) {
      fail(
        e instanceof Error ? e.message : "Unable to confirm write access",
        "write",
      );
    }
  };

  const needsSuccessfulTest = (!existing || paramsDirty) && canTest;
  // Region is stored once at create. A missing value must not fall back to
  // us-east-1, because it cannot be changed later.
  const needsEventForwarderRegion =
    !existing && setup === "event_forwarder" && !eventForwarderRegion;
  // The detected region turned out to have the picked one taken
  const eventForwarderEnvironmentTaken =
    checksWrite &&
    !!eventDestination.environment &&
    eventForwarderEnvironments.some(
      (e) =>
        e.region === eventForwarderRegion &&
        e.environment === eventDestination.environment,
    );
  const needsEventForwarderEnvironment =
    eventForwarderEnvironmentTaken ||
    (checksWrite && !eventDestination.environment && environmentRequired);
  const noCreatableProjects =
    !existing &&
    definitionsReady &&
    !canCreateForAllProjects &&
    creatableProjectIds.length === 0;
  const needsProjectSelection =
    !existing &&
    limitToProjects &&
    selectedProjectIds.length === 0 &&
    !noCreatableProjects;
  const canSave =
    !isSampleData &&
    !!datasource.name?.trim() &&
    !!datasource.type &&
    !noCreatableProjects &&
    !needsProjectSelection &&
    !needsEventForwarderRegion &&
    (!checksWrite || !!eventForwarderDraft) &&
    !needsEventForwarderEnvironment &&
    !eventForwarderAllTakenBy &&
    (!needsSuccessfulTest || testStatus === "passed") &&
    (existing ? dirty : true);

  const saveHint = (() => {
    if (isSampleData) {
      return "You cannot edit the sample Data Source connection.";
    }
    if (!datasource.name?.trim()) {
      return "Enter a Data Source name to continue";
    }
    if (noCreatableProjects) {
      return "You don't have permission to create a Data Source";
    }
    if (needsProjectSelection) {
      return "Select a Project to continue";
    }
    if (regionBlockedMessage) {
      return "The EU ingestor is not enabled for this organization";
    }
    if (needsSuccessfulTest && !connectionInputsReady) {
      return missingTestInputsHint;
    }
    if (needsSuccessfulTest && testStatus === "idle") {
      return "Test the connection to continue";
    }
    if (writeStatus === "running" || detectingRegion) {
      return detectingRegion
        ? "Finding the warehouse region"
        : "Checking write access";
    }
    if (testStatus === "running") {
      return "Testing connection";
    }
    if (testStatus === "failed") {
      return "Fix the connection to continue";
    }
    if (needsEventForwarderRegion) {
      return "Choose a warehouse region to continue";
    }
    if (eventForwarderAllTakenBy && eventForwarderRegion) {
      return `Another Event Forwarder already receives all environments in ${getDataRegionLabel(eventForwarderRegion)}`;
    }
    if (eventForwarderEnvironmentTaken && eventForwarderRegion) {
      return `${eventDestination.environment} already has an Event Forwarder in ${getDataRegionLabel(eventForwarderRegion)}. Select another environment to continue`;
    }
    if (needsEventForwarderEnvironment) {
      return "Select an environment to continue";
    }
    return "";
  })();

  // Only for a new Data Source without an Event Forwarder, which sets up its
  // own identifier types, queries, and fact table.
  const showGA4Offer =
    !existing && !checksWrite && readStatus === "passed" && ga4Table !== null;
  // The GA4 export to set up on save, if any.
  const ga4TableToSetUp = showGA4Offer && ga4Enabled ? ga4Table : null;

  // GA4's events become the first fact table. The Data Source is already
  // saved, so a failure here leaves that step for Finish Setting Up.
  const createGA4FactTable = async (datasourceId: string, path: string) => {
    const projects = getAllowedNewFactTableProjects({
      datasource: { projects: datasource.projects },
      project,
      permissionsUtil,
    });
    if (projects === null) return;
    try {
      await createGA4EventsFactTable(apiCall, {
        datasourceId,
        eventsTablePath: path,
        projects,
      });
      track("Create Fact Table", { source: "ga4-connect" });
    } catch (e) {
      console.error("Could not create the GA4 Events fact table", e);
    }
  };

  const handleSave = async () => {
    if (!canSave || !datasource.type) return;
    setSaving(true);
    setSaveError(null);
    setSaveWarning(null);
    setHasError(false);

    try {
      let id = datasource.id;
      // Whether GA4 was set up and its query works, for the success notice.
      let ga4SetUp = false;

      if (existing && id) {
        // Only send what this page edits. Description and Projects are edited
        // on the Data Source page, and sending stale copies would overwrite
        // changes made there while this form was open. Params only go up when
        // touched, since the server re-tests the connection whenever present.
        const putBody: {
          name?: string;
          params?: DataSourceInterfaceWithParams["params"];
          settings?: DataSourceInterfaceWithParams["settings"];
        } = {
          name: datasource.name,
        };
        if (paramsDirty) {
          putBody.params = datasource.params;
        }
        if (!isEqual(datasource.settings, initial.settings)) {
          putBody.settings = datasource.settings;
        }
        const res = await apiCall<{
          status: number;
          message: string;
          eventForwarderWarning?: string;
        }>(`/datasource/${id}`, {
          method: "PUT",
          body: JSON.stringify(putBody),
        });
        if (res.status > 200) {
          throw new Error(res.message);
        }
        track("Submit Datasource Connect Form", {
          source,
          mode: "edit",
          type: datasource.type,
          setup,
        });
        // Still dirty, so saving again retries the Event Forwarder
        if (res.eventForwarderWarning) {
          await mutateDefinitions({});
          setSaveWarning(
            `The Data Source was saved, but its Event Forwarder was not updated. ${res.eventForwarderWarning}`,
          );
          return;
        }
      } else {
        // Identifier types and exposure queries stay empty until Finish
        // Setting Up writes them, unless GA4 is set up now. Keep settings the
        // form did collect, such as query limits and cache time.
        const settings = {
          ...datasource.settings,
          schemaFormat,
          userIdTypes: [],
          queries: {
            ...datasource.settings?.queries,
            exposure: [],
          },
        };
        const res = await apiCall<{
          id: string;
          datasource?: DataSourceInterfaceWithParams;
        }>("/datasources", {
          method: "POST",
          body: JSON.stringify({
            ...datasource,
            settings:
              ga4TableToSetUp !== null
                ? applyGoogleAnalytics4Settings(settings, ga4TableToSetUp)
                : settings,
            ...(eventForwarderDraft
              ? { eventForwarderConfig: eventForwarderDraft }
              : {}),
          }),
        });
        id = res.id;
        track("Submit Datasource Connect Form", {
          source,
          mode: "create",
          type: datasource.type,
          setup,
          ga4: ga4TableToSetUp !== null,
        });
        // The server tests the GA4 query on save but keeps it even if it
        // fails, for example when the credentials can list tables but not
        // read them. Then the query is left for Finish Setting Up to fix, and
        // there's no point creating a fact table over the same rows.
        const ga4QueryError = res.datasource?.settings?.queries?.exposure?.find(
          (query) => query.id === GA4_EXPOSURE_QUERY_ID,
        )?.error;
        ga4SetUp = ga4TableToSetUp !== null && !ga4QueryError;
        if (res.id && ga4SetUp && ga4TableToSetUp !== null) {
          await createGA4FactTable(res.id, ga4TableToSetUp);
        }
      }

      if (!id) {
        throw new Error("Data Source was not saved");
      }

      setDirty(false);
      setParamsDirty(false);
      await mutateDefinitions({});
      await onSuccess(id, { googleAnalytics4: ga4SetUp });
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Failed to save the Data Source";
      setSaveError(message);
      setHasError(true);
      track("Data Source Connect Form Error", {
        source,
        mode,
        type: datasource.type,
        error: message.slice(0, 32),
      });
    } finally {
      setSaving(false);
    }
  };

  if (!datasource.type || !typeInfo) {
    return (
      <Callout status="error">
        Choose a supported Data Source type to continue.
      </Callout>
    );
  }

  const type = datasource.type as DataSourceType;
  const readAccessTarget = datasource.name?.trim() || typeInfo.display;
  const testBorderColor =
    testStatus === "failed"
      ? "var(--red-7)"
      : testStatus === "passed"
        ? "var(--green-7)"
        : "var(--gray-a5)";

  return (
    <Grid
      // From lg up the form and instructions sit side by side and scroll
      // independently, so the grid is locked to the viewport below the top
      // nav and the save bar stays under the form. Below lg everything stacks
      // (form, instructions, save bar) and the page scrolls normally.
      // The form track keeps a real minimum so the shared connection forms'
      // two-up fields are not crushed beside the instructions.
      columns={{ initial: "1", lg: "minmax(640px, 1fr) minmax(320px, 420px)" }}
      rows={{ initial: "auto", lg: "minmax(0, 1fr) auto" }}
      areas={{
        initial: '"form" "instructions" "footer"',
        lg: '"form instructions" "footer instructions"',
      }}
      height={{ initial: "auto", lg: "calc(100dvh - var(--page-top-offset))" }}
      overflow={{ initial: "visible", lg: "hidden" }}
    >
      <Box
        gridArea="form"
        py="5"
        px="6"
        minWidth="0"
        minHeight="0"
        overflowY={{ initial: "visible", lg: "auto" }}
        style={{ scrollbarGutter: "stable" }}
      >
        <Flex align="center" gap="3" wrap="wrap" mb="2">
          <DataSourceTypeIcon icon={typeInfo.icon} size="lg" />
          <Heading as="h1" size="xl" mb="0">
            {existing
              ? `Edit ${typeInfo.display}`
              : `Connect ${typeInfo.display}`}
          </Heading>
          {setup === "event_forwarder" ? (
            <Badge label="Event Forwarder" color="violet" variant="soft" />
          ) : null}
        </Flex>
        <Text as="p" color="text-mid" mb="4">
          {checksWrite
            ? "GrowthBook reads your data to run analysis, and writes forwarded events to the destination below."
            : setup === "event_forwarder"
              ? "GrowthBook reads your data to run analysis, and the Event Forwarder writes events with the same credentials. They need read and write access."
              : "GrowthBook reads your data to run analysis. It only needs read access."}
        </Text>

        {isSampleData && (
          <Callout status="warning" mb="4">
            You cannot edit the sample Data Source connection.
          </Callout>
        )}

        <Frame mb="4">
          <Heading as="h3" size="md" mb="4">
            Connection
          </Heading>
          <TextField
            label="Data Source name"
            name="name"
            required
            markRequired
            value={datasource.name || ""}
            onChange={onChange}
            disabled={isSampleData}
            autoFocus={!existing}
            mb={!existing && definitionsReady ? "1" : "3"}
          />
          {!existing && definitionsReady ? (
            <DataSourceProjectScope
              limitToProjects={limitToProjects}
              selectedIds={selectedProjectIds}
              canCreateForAllProjects={canCreateForAllProjects}
              projects={projectChoices}
              onChange={(limited, ids) => {
                setProjectsTouched(true);
                setLimitOverride(limited);
                updateDatasource({
                  ...datasource,
                  projects: limited ? ids : [],
                });
              }}
            />
          ) : null}
          <ConnectionSettings
            datasource={datasource}
            existing={existing}
            hasError={hasError}
            setDatasource={updateDatasource}
            setDirty={setDirty}
            connectionOnly
            keyPairGenerator={keyPairGenerator}
            hideSnowflakeSchema={checksWrite && datasource.type === "snowflake"}
            generatedPassword={
              !existing && hasGeneratedPassword(datasource, initial)
            }
          />
          <EditSchemaOptions
            datasource={datasource}
            setDatasource={updateDatasource}
            setDirty={setDirty}
          />
        </Frame>

        {checksWrite ? (
          <EventForwarderDestinationFields
            type={type}
            params={datasource.params}
            location={eventDestination.location}
            tablePrefix={eventDestination.tablePrefix}
            zerobusEndpoint={eventDestination.zerobusEndpoint}
            onLocationChange={(location) =>
              updateEventDestination({ location })
            }
            onTablePrefixChange={(tablePrefix) =>
              updateEventDestination({ tablePrefix })
            }
            onZerobusEndpointChange={(zerobusEndpoint) =>
              updateEventDestination({ zerobusEndpoint })
            }
            schemaDefaultsToConnection={false}
            disabled={isSampleData}
          />
        ) : null}

        {canTest && (
          <Frame
            mb="4"
            style={{
              borderColor: testBorderColor,
              borderWidth: 1,
              borderStyle: "solid",
            }}
          >
            <Flex align="center" justify="between" gap="3" mb="2">
              <Heading as="h3" size="md" mb="0">
                Connection Test
              </Heading>
              <Button
                variant="outline"
                size="sm"
                disabled={
                  !connectionInputsReady ||
                  testStatus === "running" ||
                  detectingRegion ||
                  isSampleData
                }
                loading={testStatus === "running" || detectingRegion}
                icon={<PiArrowClockwise />}
                onClick={runTest}
              >
                {testStatus === "idle"
                  ? "Test connection"
                  : testStatus === "running"
                    ? "Testing"
                    : "Retry test"}
              </Button>
            </Flex>
            {readStatus === "idle" || readStatus === "running" ? (
              <Text as="p" size="sm" color="text-mid" mb="0">
                {!connectionInputsReady
                  ? missingTestInputsHint
                  : checksWrite
                    ? "Checks that GrowthBook can read your data and create tables in the event destination."
                    : "Checks that GrowthBook can connect and read your data."}
              </Text>
            ) : (
              <Flex direction="column" gap="3" mt="3">
                <ConnectionTestRow
                  access="read"
                  status={readStatus}
                  name={readAccessTarget}
                  error={readStatus === "failed" ? readMessage : null}
                />
                {showGA4Offer ? (
                  <Box>
                    <Separator size="4" mb="4" />
                    <Heading as="h4" size="sm" mb="1">
                      Google Analytics 4 Detected
                    </Heading>
                    <Text as="p" color="text-mid" mb="0">
                      GrowthBook can configure your Data Source for GA4 so you
                      can start creating metrics right away.
                    </Text>
                    {ga4Exports.length > 1 ? (
                      <Box mt="3">
                        <Select
                          label="GA4 dataset"
                          disabled={!ga4Enabled}
                          value={ga4Table}
                          setValue={setGA4Table}
                        >
                          {ga4Exports.map((path) => (
                            <SelectItem key={path} value={path}>
                              {getGA4DatasetName(path)}
                            </SelectItem>
                          ))}
                        </Select>
                      </Box>
                    ) : null}
                    {/* Stays put when unchecked, so the checkbox doesn't jump. */}
                    <Box
                      mt="4"
                      p="4"
                      style={{
                        border: "1px solid var(--gray-a5)",
                        borderRadius: "var(--radius-3)",
                        background: "var(--gray-a2)",
                      }}
                    >
                      <Text as="p" weight="semibold" mb="3">
                        Configuring GA4 creates:
                      </Text>
                      <Flex direction="column" gap="2" mb="3">
                        <GA4SetupItem label="Identifier types">
                          <Text mono>user_id</Text>,{" "}
                          <Text mono>anonymous_id</Text>
                        </GA4SetupItem>
                        <GA4SetupItem label="Experiment assignment query" />
                        <GA4SetupItem label="Fact table">
                          {GA4_EVENTS_TEMPLATE.name} (event stream)
                        </GA4SetupItem>
                      </Flex>
                      <Text as="p" size="sm" color="text-mid" mb="0">
                        You can edit or remove any of these later.
                      </Text>
                    </Box>
                    <Checkbox
                      mt="4"
                      weight="regular"
                      label="Yes, configure my Data Source for GA4"
                      value={ga4Enabled}
                      setValue={setGA4Enabled}
                    />
                  </Box>
                ) : null}
                {checksWrite &&
                writeStatus === "running" &&
                !detectingRegion ? (
                  <Text as="p" size="sm" color="text-mid" mb="0">
                    Checking write access
                  </Text>
                ) : null}
                {checksWrite &&
                (writeStatus === "passed" || writeStatus === "failed") ? (
                  <ConnectionTestRow
                    access="write"
                    status={writeStatus}
                    name={
                      eventDestination.location.trim() ||
                      (type === "bigquery" ? "your dataset" : "your schema")
                    }
                    error={writeStatus === "failed" ? writeMessage : null}
                  />
                ) : null}
                {checksWrite &&
                readStatus === "failed" &&
                writeStatus === "idle" ? (
                  <Text as="p" size="sm" color="text-mid" mb="0">
                    Write access was not checked.
                  </Text>
                ) : null}
                {checksWrite && detectingRegion ? (
                  <Text as="p" size="sm" color="text-mid" mb="0">
                    Finding the warehouse region
                  </Text>
                ) : null}
                {checksWrite &&
                writeStatus === "passed" &&
                regionChoiceRequired &&
                sinkType ? (
                  <Box>
                    <Text as="div" weight="semibold" mb="1">
                      <LabelWithHelp
                        label="Warehouse region"
                        help={warehouseRegionHelp(sinkType)}
                      />
                    </Text>
                    <Text as="p" size="sm" color="text-mid" mb="2">
                      {detectedWarehouseRegionId && manualWarehouseRegionId
                        ? "We detected your warehouse region. Confirm it below or choose a different region. "
                        : detectedWarehouseRegionId
                          ? `We detected ${detectedWarehouseRegionId}, but its mapped ingestor is not enabled. If this detection is incorrect, choose a different region. `
                          : "We could not detect your warehouse region. Choose it below so GrowthBook can route events to the closest ingestor. "}
                      <Text
                        as="span"
                        size="sm"
                        color="text-mid"
                        fontStyle="italic"
                      >
                        This can&apos;t be changed later.
                      </Text>
                    </Text>
                    <Box maxWidth="360px">
                      <SelectField
                        aria-label="Warehouse region"
                        value={manualWarehouseRegionId}
                        onChange={chooseManualRegion}
                        placeholder="Select a region"
                        options={regionOptions}
                        sort={false}
                        size="md"
                        legacyLabelFormatting={false}
                        noOptionsMessage={() => "No matching regions"}
                      />
                    </Box>
                  </Box>
                ) : null}
                {checksWrite &&
                writeStatus === "passed" &&
                regionBlockedMessage ? (
                  <Callout status="error">{regionBlockedMessage}</Callout>
                ) : null}
                {checksWrite && writeStatus === "passed" && resolvedRegion ? (
                  <>
                    <Text as="p" size="sm" color="text-mid" mb="0">
                      Events will be routed to GrowthBook&apos;s{" "}
                      <Text as="span" size="sm" weight="medium">
                        {ingestorForRegion(resolvedRegion)}
                      </Text>
                      , then written to your warehouse.
                    </Text>
                    {/* Environment doesn't affect the test, so it doesn't reset it */}
                    <EventForwarderAllTakenCallout region={resolvedRegion} />
                    <Box maxWidth="360px">
                      <EventForwarderEnvironmentField
                        value={eventDestination.environment ?? ""}
                        onChange={(environment) => {
                          setEventDestination((current) => ({
                            ...current,
                            environment,
                          }));
                          setDirty(true);
                        }}
                        region={resolvedRegion}
                        disabled={isSampleData}
                      />
                    </Box>
                  </>
                ) : null}
              </Flex>
            )}
          </Frame>
        )}

        {saveError || saveWarning ? (
          <Box ref={saveMessageRef} mb="4">
            <Callout status={saveError ? "error" : "warning"}>
              {saveError || saveWarning}
            </Callout>
          </Box>
        ) : null}
      </Box>

      <Box gridArea="instructions" minWidth="0" minHeight="0">
        <DataSourceConnectInstructions
          type={type}
          displayName={typeInfo.display}
          docs={typeInfo.docs}
          setup={setup}
          params={datasource.params}
          existing={existing}
          // Saving requires a passing connection test, so on edit the saved
          // user exists in the warehouse and the SQL can alter it.
          savedParams={existing ? initial.params : null}
          eventForwarderRegion={eventForwarderRegion}
          eventForwarderDestination={instructionsEventDestination}
          snowflakeKeyPair={snowflakeKeyPair}
        />
      </Box>

      <Flex
        gridArea="footer"
        align="center"
        justify="end"
        gap="4"
        wrap="wrap"
        px="6"
        py="4"
        style={{
          background: "var(--background-color)",
          borderTop: "1px solid var(--gray-a5)",
        }}
      >
        {saveHint ? (
          <Text size="sm" color="text-mid">
            {saveHint}
          </Text>
        ) : null}
        <Button variant="ghost" onClick={onCancel}>
          {saveWarning ? "Close" : existing ? "Cancel" : "Back"}
        </Button>
        <Button disabled={!canSave} loading={saving} onClick={handleSave}>
          {existing ? "Save changes" : "Create Data Source"}
        </Button>
      </Flex>
    </Grid>
  );
}

function GA4SetupItem({
  label,
  children,
}: {
  label: string;
  children?: ReactNode;
}) {
  return (
    <Flex align="center" gap="2">
      <Box style={{ color: "var(--violet-11)" }} flexShrink="0">
        <PiCheck />
      </Box>
      <Text>
        <Text weight="semibold">{label}</Text>
        {children ? <> {children}</> : null}
      </Text>
    </Flex>
  );
}

function ConnectionTestRow({
  access,
  status,
  name,
  error,
}: {
  access: "read" | "write";
  status: "passed" | "failed";
  name: string;
  error: string | null;
}) {
  const passed = status === "passed";
  const verb = access === "write" ? "write" : "read";

  return (
    <Box>
      <Flex align="center" gap="3">
        <Flex
          align="center"
          justify="center"
          flexShrink="0"
          aria-hidden
          style={{
            width: 22,
            height: 22,
            borderRadius: "50%",
            background: passed ? "var(--green-a3)" : "var(--red-a3)",
            color: passed ? "var(--green-11)" : "var(--red-11)",
          }}
        >
          {passed ? <PiCheckBold size={12} /> : <PiXBold size={12} />}
        </Flex>
        <Text as="span" size="sm" color="text-high">
          {passed
            ? `Confirmed ${verb} access to`
            : `Could not confirm ${verb} access to`}{" "}
          <Text as="span" size="sm" weight="medium">
            {name}
          </Text>
        </Text>
      </Flex>
      {!passed && error ? (
        <Callout status="error" size="sm" mt="3">
          <Text as="span" size="sm" mono overflowWrap="anywhere">
            {error}
          </Text>
        </Callout>
      ) : null}
    </Box>
  );
}
