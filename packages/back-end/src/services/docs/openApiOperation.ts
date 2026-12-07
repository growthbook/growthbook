import { existsSync, readFileSync } from "fs";
import path from "path";
import yaml from "js-yaml";

type JsonObject = Record<string, unknown>;

export type OpenApiDocument = {
  paths: Record<string, Record<string, unknown>>;
  components?: JsonObject;
};

export type OperationSection = "all" | "request" | "responses";

export type OperationSummary = {
  operationId: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  deprecated: boolean;
};

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

let cachedSpec: OpenApiDocument | null = null;

export function loadOpenApiSpec(): OpenApiDocument | null {
  if (cachedSpec) return cachedSpec;
  const file = path.join(__dirname, "..", "..", "..", "generated", "spec.yaml");
  if (!existsSync(file)) return null;
  const parsed = yaml.load(readFileSync(file, "utf8"));
  if (!isObject(parsed) || !isObject(parsed.paths)) return null;
  cachedSpec = parsed as OpenApiDocument;
  return cachedSpec;
}

function findOperation(
  spec: OpenApiDocument,
  operationId: string,
): { method: string; path: string; op: JsonObject } | null {
  for (const [apiPath, item] of Object.entries(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (isObject(op) && op.operationId === operationId) {
        return { method, path: apiPath, op };
      }
    }
  }
  return null;
}

export function getOperationSummary(
  spec: OpenApiDocument,
  operationId: string,
): OperationSummary | null {
  const found = findOperation(spec, operationId);
  if (!found) return null;
  return {
    operationId,
    method: found.method.toUpperCase(),
    path: `/api${found.path}`,
    summary: typeof found.op.summary === "string" ? found.op.summary : "",
    description:
      typeof found.op.description === "string" ? found.op.description : "",
    deprecated: found.op.deprecated === true,
  };
}

// The `components` entries a node references, directly or through other
// components, grouped by kind (schemas, parameters, responses).
function referencedComponents(
  spec: OpenApiDocument,
  root: unknown,
): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  const seen = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!isObject(node)) return;
    const ref = node.$ref;
    if (typeof ref === "string" && ref.startsWith("#/components/")) {
      if (!seen.has(ref)) {
        seen.add(ref);
        const [kind, name] = ref.slice("#/components/".length).split("/");
        const group = spec.components?.[kind];
        const target = isObject(group) ? group[name] : undefined;
        if (target !== undefined) {
          out[kind] ??= {};
          out[kind][name] = target;
          visit(target);
        }
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(root);
  return out;
}

function yamlBlock(doc: JsonObject): string {
  const body = yaml.dump(doc, { noRefs: true, lineWidth: -1 }).trimEnd();
  return ["```yaml", body, "```"].join("\n");
}

export function renderOperation(
  spec: OpenApiDocument,
  operationId: string,
  section: OperationSection = "all",
): { title: string; content: string } | null {
  const found = findOperation(spec, operationId);
  if (!found) return null;
  const { op, method } = found;
  const title = typeof op.summary === "string" ? op.summary : operationId;

  const skip = new Set(["x-codeSamples", "tags"]);
  if (section === "request") skip.add("responses");
  if (section === "responses") skip.add("parameters").add("requestBody");
  const operation = Object.fromEntries(
    Object.entries(op).filter(([key]) => !skip.has(key)),
  );
  const components = referencedComponents(spec, operation);

  const content = [
    `# ${title}`,
    "",
    `${method.toUpperCase()} /api${found.path}`,
    "",
    "OpenAPI for this operation, with the components it references:",
    "",
    yamlBlock({
      operation,
      ...(Object.keys(components).length ? { components } : {}),
    }),
  ].join("\n");
  return { title, content };
}

function getModelSchema(spec: OpenApiDocument, name: string): unknown {
  const schemas = spec.components?.schemas;
  return isObject(schemas) ? schemas[name] : undefined;
}

export function getModelDescription(
  spec: OpenApiDocument,
  name: string,
): string | null {
  const schema = getModelSchema(spec, name);
  if (!isObject(schema)) return null;
  return typeof schema.description === "string" ? schema.description : "";
}

export function renderModel(
  spec: OpenApiDocument,
  name: string,
): { title: string; content: string } | null {
  const schema = getModelSchema(spec, name);
  if (!isObject(schema)) return null;
  const components = referencedComponents(spec, schema);
  const content = [
    `# ${name}`,
    "",
    "OpenAPI schema from the GrowthBook REST API, with the components it references:",
    "",
    yamlBlock({
      [name]: schema,
      ...(Object.keys(components).length ? { components } : {}),
    }),
  ].join("\n");
  return { title: name, content };
}
