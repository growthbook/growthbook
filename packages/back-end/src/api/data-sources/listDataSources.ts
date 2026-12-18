import { listDataSourcesValidator } from "shared/validators";
import {
  getDataSourcesByOrganization,
  toDataSourceApiInterface,
} from "back-end/src/models/DataSourceModel";
import {
  applyFilter,
  applyPagination,
  createApiRequestHandler,
} from "back-end/src/util/handler";
import { getForwarderEnvironmentsByDataSource } from "back-end/src/services/datasourceChanges";

export const listDataSources = createApiRequestHandler(
  listDataSourcesValidator,
)(async (req) => {
  const dataSources = await getDataSourcesByOrganization(req.context);

  // TODO: Move sorting/limiting to the database query for better performance
  const { filtered, returnFields } = applyPagination(
    dataSources
      .filter((datasource) =>
        applyFilter(req.query.projectId, datasource.projects, true),
      )
      .sort((a, b) => a.id.localeCompare(b.id)),
    req.query,
  );

  const forwarderEnvironments = await getForwarderEnvironmentsByDataSource(
    req.context,
  );
  return {
    dataSources: filtered.map((dataSource) =>
      toDataSourceApiInterface(
        dataSource,
        forwarderEnvironments.get(dataSource.id),
      ),
    ),
    ...returnFields,
  };
});
