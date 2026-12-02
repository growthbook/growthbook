import {
  allEnvironmentsTakenMessage,
  defaultEventForwarderDestination,
  eventDestinationWithConnectionSchema,
  eventForwarderDestinationFromDatasource,
  narrowsEventForwarderEnvironments,
} from "@/components/DataSourceSetup/EventForwarderDestinationFields";

describe("eventDestinationWithConnectionSchema", () => {
  const destination = {
    location: "GROWTHBOOK_EVENTS",
    tablePrefix: "GB",
    zerobusEndpoint: "",
  };

  it("copies a Snowflake schema into an untouched destination", () => {
    expect(
      eventDestinationWithConnectionSchema(destination, "PUBLIC", false),
    ).toEqual({ ...destination, location: "PUBLIC" });
  });

  it("follows the schema as it changes until the destination is edited", () => {
    expect(
      eventDestinationWithConnectionSchema(destination, "OTHER", false),
    ).toEqual({ ...destination, location: "OTHER" });
  });

  it("keeps the destination default when the connection schema is blank", () => {
    expect(eventDestinationWithConnectionSchema(destination, "", false)).toBe(
      destination,
    );
    expect(
      eventDestinationWithConnectionSchema(destination, "   ", false),
    ).toBe(destination);
  });

  it("keeps a user-edited destination when the connection schema changes", () => {
    const edited = { ...destination, location: "MY_EVENTS" };
    expect(eventDestinationWithConnectionSchema(edited, "PUBLIC", true)).toBe(
      edited,
    );
  });

  it("keeps an edited destination even when it matches the default", () => {
    expect(
      eventDestinationWithConnectionSchema(destination, "PUBLIC", true),
    ).toBe(destination);
  });

  it("leaves other warehouses alone", () => {
    expect(eventDestinationWithConnectionSchema(destination, null, false)).toBe(
      destination,
    );
  });
});

describe("defaultEventForwarderDestination", () => {
  it("uses an uppercase schema and prefix for Snowflake", () => {
    expect(defaultEventForwarderDestination("snowflake")).toEqual({
      location: "GROWTHBOOK_EVENTS",
      tablePrefix: "GB",
      zerobusEndpoint: "",
    });
  });

  it("uses a lowercase dataset and prefix for BigQuery", () => {
    expect(defaultEventForwarderDestination("bigquery")).toEqual({
      location: "growthbook_events",
      tablePrefix: "gb",
      zerobusEndpoint: "",
    });
  });

  it("uses a lowercase schema and prefix for Databricks", () => {
    expect(defaultEventForwarderDestination("databricks")).toEqual({
      location: "growthbook_events",
      tablePrefix: "gb",
      zerobusEndpoint: "",
    });
  });
});

describe("eventForwarderDestinationFromDatasource", () => {
  it("reads a saved BigQuery dataset and prefix", () => {
    expect(
      eventForwarderDestinationFromDatasource({
        type: "bigquery",
        eventForwarderConfig: {
          sinkType: "bigquery",
          status: "ready",
          inHouseConsumer: true,
          config: {
            projectId: "analytics",
            dataset: "saved_dataset",
            tablePrefix: "evt",
          },
        },
      }),
    ).toEqual({
      location: "saved_dataset",
      tablePrefix: "evt",
      zerobusEndpoint: "",
    });
  });

  it("reads a saved Snowflake schema and prefix", () => {
    expect(
      eventForwarderDestinationFromDatasource({
        type: "snowflake",
        eventForwarderConfig: {
          sinkType: "snowflake",
          status: "ready",
          inHouseConsumer: true,
          config: {
            database: "ANALYTICS",
            schema: "SAVED_SCHEMA",
            tablePrefix: "EVT",
          },
        },
      }),
    ).toEqual({
      location: "SAVED_SCHEMA",
      tablePrefix: "EVT",
      zerobusEndpoint: "",
    });
  });

  it("reads a saved Databricks catalog, schema, prefix, and Zerobus endpoint", () => {
    expect(
      eventForwarderDestinationFromDatasource({
        type: "databricks",
        eventForwarderConfig: {
          sinkType: "databricks",
          status: "ready",
          inHouseConsumer: true,
          config: {
            catalog: "main",
            schema: "saved_schema",
            tablePrefix: "evt",
            zerobusEndpoint:
              "https://adb.zerobus.us-east-1.cloud.databricks.com",
          },
        },
      }),
    ).toEqual({
      location: "saved_schema",
      tablePrefix: "evt",
      zerobusEndpoint: "https://adb.zerobus.us-east-1.cloud.databricks.com",
      catalog: "main",
    });
  });

  it("falls back to the Snowflake default when no configuration exists", () => {
    expect(
      eventForwarderDestinationFromDatasource({
        type: "snowflake",
        eventForwarderConfig: null,
      }),
    ).toEqual(defaultEventForwarderDestination("snowflake"));
  });

  it("falls back to the BigQuery default when the configuration and type are missing", () => {
    expect(eventForwarderDestinationFromDatasource({})).toEqual(
      defaultEventForwarderDestination("bigquery"),
    );
  });
});

describe("allEnvironmentsTakenMessage", () => {
  const datasources = [{ id: "ds_a", name: "Warehouse A" }];

  it("is undefined when no other forwarder receives all environments", () => {
    const claimed = [
      { datasourceId: "ds_a", environment: "production" },
      { datasourceId: "ds_own", environment: "" },
    ];
    expect(
      allEnvironmentsTakenMessage(claimed, datasources, "ds_own"),
    ).toBeUndefined();
  });

  it("names the Data Source when it is readable, and says to ask an admin when it is not", () => {
    expect(
      allEnvironmentsTakenMessage(
        [{ datasourceId: "ds_a", environment: "" }],
        datasources,
      ),
    ).toContain("The Event Forwarder on Warehouse A receives");
    expect(
      allEnvironmentsTakenMessage(
        [{ datasourceId: "ds_hidden", environment: "" }],
        datasources,
      ),
    ).toContain("Ask an admin");
  });
});

describe("narrowsEventForwarderEnvironments", () => {
  it("is true when the pick drops some saved environments", () => {
    expect(narrowsEventForwarderEnvironments([], "dev")).toBe(true);
    expect(narrowsEventForwarderEnvironments(["prod", "dev"], "dev")).toBe(
      true,
    );
    expect(narrowsEventForwarderEnvironments(["prod"], "dev")).toBe(true);
  });

  it("is false when nothing is dropped or nothing is picked", () => {
    expect(narrowsEventForwarderEnvironments(["dev"], "dev")).toBe(false);
    expect(narrowsEventForwarderEnvironments([], "")).toBe(false);
  });
});
