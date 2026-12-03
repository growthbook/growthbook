import { QueryInterface, QueryStatus } from "shared/types/query";
import { ReqContext } from "back-end/types/request";
import { SourceIntegrationInterface } from "back-end/src/types/Integration";

export const createMockQuery = (
  id: string,
  status: QueryStatus,
  dependencies: string[] = [],
): QueryInterface => ({
  id,
  organization: "test-org",
  datasource: "test-ds",
  language: "sql",
  query: "SELECT 1",
  status,
  dependencies,
  createdAt: new Date(),
  heartbeat: new Date(),
  queryType: "pastExperiment",
  // Succeeded docs need a stored result for assertQueryMapComplete
  result: [],
});

export const MAX_CONCURRENT_QUERIES = 5;

export const createMockIntegration = (): SourceIntegrationInterface => {
  return {
    datasource: {
      id: "test-ds",
      type: "postgres",
      settings: {
        maxConcurrentQueries: String(MAX_CONCURRENT_QUERIES),
      },
    },
    context: {
      org: { id: "test-org" },
    },
    getSourceProperties: () => ({ queryLanguage: "sql" }),
  } as unknown as SourceIntegrationInterface;
};

export const createMockContext = (): ReqContext => {
  return {
    org: { id: "test-org" },
    permissions: {
      canRunExperimentQueries: () => true,
      throwPermissionError: () => {
        throw new Error("Permission denied");
      },
    },
  } as unknown as ReqContext;
};
