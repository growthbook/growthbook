import type { DataSourceInterface } from "shared/types/datasource";
import type { ReqContextClass } from "back-end/src/services/context";

// Query-building and dialect tests never read the request context.
const unusedContext = {} as ReqContextClass;

export function buildTestIntegration<T>(
  Integration: new (
    context: ReqContextClass,
    datasource: DataSourceInterface,
  ) => T,
  datasource: Partial<DataSourceInterface>,
): T {
  return new Integration(unusedContext, datasource as DataSourceInterface);
}
