import { postFactTableFilterValidator } from "shared/validators";
import {
  createFactFilter,
  getFactTable,
  toFactTableFilterApiInterface,
} from "back-end/src/models/FactTableModel";
import { createApiRequestHandler } from "back-end/src/util/handler";
import { NotFoundError } from "back-end/src/util/errors";

export const postFactTableFilter = createApiRequestHandler(
  postFactTableFilterValidator,
)(async (req) => {
  const factTable = await getFactTable(req.context, req.params.factTableId);
  if (!factTable) {
    throw new NotFoundError("Could not find factTable with that id");
  }

  if (!req.context.permissions.canCreateAndUpdateFactFilter(factTable)) {
    req.context.permissions.throwPermissionError();
  }

  if (req.body.managedBy && !factTable.managedBy) {
    throw new Error(
      "A filter can only be managed by the API or Terraform when its Fact Table is too.",
    );
  }

  const filter = await createFactFilter(factTable, {
    description: "",
    ...req.body,
  });

  return {
    factTableFilter: toFactTableFilterApiInterface(
      {
        ...factTable,
        filters: [...factTable.filters, filter],
      },
      filter.id,
    ),
  };
});
