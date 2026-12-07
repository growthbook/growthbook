import { OpenApiRoute } from "back-end/src/util/handler";
import { getDocsPageHandler, searchDocsHandler } from "./docs";

export const docsRoutes: OpenApiRoute[] = [
  searchDocsHandler,
  getDocsPageHandler,
];
