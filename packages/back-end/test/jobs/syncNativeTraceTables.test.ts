import type Agenda from "agenda";
import { SPANS_TABLE_ID, MODEL_CALLS_TABLE_ID } from "shared/nativeTraces";
import addTraceTableJob from "back-end/src/jobs/syncNativeTraceTables";

const mockFind = jest.fn();
const mockMark = jest.fn();
const mockSource = jest.fn();
const mockTable = jest.fn();
const mockInsert = jest.fn();
const mockRefresh = jest.fn();
const mockEnabled = jest.fn();
const mockPremium = jest.fn();
const mockGetMetric = jest.fn();
const mockCreateMetric = jest.fn();
jest.mock("back-end/src/util/mongo.util", () => ({
  getCollection: () => ({ find: mockFind, updateOne: mockMark }),
}));
jest.mock("back-end/src/services/organizations", () => ({
  getContextForAgendaJobByOrgId: (id: string) => ({
    org: { id },
    hasPremiumFeature: () => mockPremium(),
    models: {
      factMetrics: {
        getById: (id: string) => mockGetMetric(id),
        create: (props: unknown) => mockCreateMetric(props),
      },
    },
  }),
}));
jest.mock("back-end/src/services/growthbook", () => ({
  getTrustedOrgAttributes: jest.fn(),
  getBackendFeatureValue: () => mockEnabled(),
}));
jest.mock("back-end/src/models/DataSourceModel", () => ({
  getDataSourceById: (...args: unknown[]) => mockSource(...args),
}));
jest.mock("back-end/src/models/FactTableModel", () => ({
  getFactTable: (_: unknown, id: string) => ({ id, datasource: "ds" }),
  createFactTable: (...args: unknown[]) => mockInsert(...args),
  dangerouslyGetFactTableByIdBypassPermission: (...args: unknown[]) =>
    mockTable(...args),
  dangerouslySyncManagedWarehouseFactTable: (...args: unknown[]) =>
    mockRefresh(...args),
}));
jest.mock("back-end/src/api/fact-metrics/postFactMetric", () => ({
  getCreateMetricPropsFromBody: (
    body: { numerator: { factTableId: string } },
    _: unknown,
    getTable: (id: string) => { datasource: string },
  ) => ({
    ...body,
    datasource: getTable(body.numerator.factTableId).datasource,
  }),
}));
jest.mock("back-end/src/util/logger", () => ({ logger: { error: jest.fn() } }));
const stamp = new Date();
const row = {
  organization: "org",
  id: "ds",
  dateUpdated: stamp,
  nativeTraceHealth: { receivedAt: 10 },
};
const source = {
  id: "ds",
  projects: ["p"],
  type: "growthbook_clickhouse",
  settings: {
    tracesProvisioned: true,
    tracesSchemaVersion: 9,
    traceMapping: { user: "app.uid" },
  },
};
async function run() {
  const define = jest.fn();
  const job = { repeatEvery: jest.fn(), unique: jest.fn(), save: jest.fn() };
  await addTraceTableJob({ define, create: () => job } as unknown as Agenda);
  await define.mock.calls[0][2]();
}
beforeEach(() => {
  jest.resetAllMocks();
  mockFind.mockReturnValue([row]);
  mockSource.mockResolvedValue(source);
  mockEnabled.mockReturnValue(true);
  mockTable.mockResolvedValue(null);
  mockPremium.mockReturnValue(true);
});
it("gates managed tables on preview availability and schema readiness", async () => {
  mockEnabled.mockReturnValue(false);
  await run();
  mockEnabled.mockReturnValue(true);
  mockSource.mockResolvedValue({
    ...source,
    settings: { tracesProvisioned: true, tracesSchemaVersion: 8 },
  });
  await run();
  expect(mockInsert).not.toHaveBeenCalled();
  expect(mockMark).not.toHaveBeenCalled();
});
it("starts with Spans and only adds Model Calls after AI detection", async () => {
  await run();
  expect(mockInsert.mock.calls.map(([, table]) => table.id)).toEqual([
    SPANS_TABLE_ID,
  ]);
  mockTable.mockResolvedValueOnce({
    id: SPANS_TABLE_ID,
    datasource: "ds",
    managedBy: "api",
  });
  mockFind.mockReturnValue([{ ...row, nativeTraceHealth: { aiAt: 42 } }]);
  await run();
  expect(mockInsert.mock.calls[1][1]).toMatchObject({
    id: MODEL_CALLS_TABLE_ID,
    projects: ["p"],
  });
  expect(mockRefresh.mock.calls[0][2].sql).toContain("app.uid");
  expect(mockMark.mock.calls[1][0]).toMatchObject({
    dateUpdated: stamp,
    organization: "org",
    id: "ds",
  });
  expect(mockMark.mock.calls[1][1].$set.nativeTraceSync.ai).toBe(true);
});
it("leaves failed work pending and resyncs the existing table on retry", async () => {
  mockInsert.mockRejectedValueOnce(new Error("concurrent create"));
  await run();
  expect(mockMark).not.toHaveBeenCalled();
  mockTable.mockResolvedValue({
    id: SPANS_TABLE_ID,
    datasource: "ds",
    managedBy: "api",
  });
  await run();
  expect(mockInsert).toHaveBeenCalledTimes(1);
  expect(mockRefresh).toHaveBeenCalledTimes(1);
  expect(mockMark).toHaveBeenCalledTimes(1);
});
it("never overwrites an unrelated table with the same ID", async () => {
  mockTable.mockResolvedValue({
    id: SPANS_TABLE_ID,
    datasource: "ds",
    managedBy: "",
  });
  await run();
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(mockMark).not.toHaveBeenCalled();
});
it("creates the starter metrics once, when AI traces first arrive", async () => {
  await run();
  expect(mockCreateMetric).not.toHaveBeenCalled();

  const aiRow = { ...row, nativeTraceHealth: { aiAt: 42 } };
  mockFind.mockReturnValue([aiRow]);
  mockGetMetric.mockImplementation((id) =>
    id === "fact__ch_llm_error_rate" ? { id } : null,
  );
  await run();
  expect(mockCreateMetric.mock.calls.map(([m]) => m.name)).toEqual([
    "LLM calls per user",
    "p95 LLM latency",
    "Tokens per LLM call",
  ]);
  expect(mockCreateMetric.mock.calls[0][0]).toMatchObject({
    id: "fact__ch_llm_calls_per_user",
    datasource: "ds",
    projects: ["p"],
  });

  mockCreateMetric.mockClear();
  mockGetMetric.mockReturnValue(null);
  mockFind.mockReturnValue([{ ...aiRow, nativeTraceSync: { ai: true } }]);
  await run();
  expect(mockCreateMetric).not.toHaveBeenCalled();
});
it("skips the latency metric on plans without quantile metrics", async () => {
  mockPremium.mockReturnValue(false);
  mockFind.mockReturnValue([{ ...row, nativeTraceHealth: { aiAt: 42 } }]);
  await run();
  const names = mockCreateMetric.mock.calls.map(([m]) => m.name);
  expect(names).toHaveLength(3);
  expect(names).not.toContain("p95 LLM latency");
  expect(mockMark).toHaveBeenCalledTimes(1);
});
