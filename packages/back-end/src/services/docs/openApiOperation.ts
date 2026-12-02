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
const MAX_DEPTH = 12;

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function omit(obj: JsonObject, key: string): JsonObject {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));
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

function lookupRef(spec: OpenApiDocument, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let cur: unknown = spec;
  for (const raw of ref.slice(2).split("/")) {
    if (!isObject(cur)) return undefined;
    cur = cur[raw.replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return cur;
}

type Resolved = {
  schema: JsonObject;
  nullable: boolean;
  refs: string[];
  cycleRef: string | null;
};

// Follows $refs, merges allOf and collapses `anyOf: [X, null]` into X.
function resolve(
  spec: OpenApiDocument,
  raw: unknown,
  refs: string[],
): Resolved {
  let node: JsonObject = isObject(raw) ? raw : {};
  let nullable = false;
  let stack = refs;
  for (let i = 0; i < 20; i++) {
    if (typeof node.$ref === "string") {
      const ref = node.$ref;
      if (stack.includes(ref)) {
        return { schema: {}, nullable, refs: stack, cycleRef: ref };
      }
      stack = [...stack, ref];
      const target = lookupRef(spec, ref);
      node = { ...(isObject(target) ? target : {}), ...omit(node, "$ref") };
      continue;
    }
    if (Array.isArray(node.allOf)) {
      node = mergeAllOf(spec, node, stack);
      continue;
    }
    const key = Array.isArray(node.anyOf)
      ? "anyOf"
      : Array.isArray(node.oneOf)
        ? "oneOf"
        : null;
    if (key) {
      const variants = node[key] as unknown[];
      const nonNull = variants.filter(
        (v) => !(isObject(v) && v.type === "null"),
      );
      if (nonNull.length < variants.length) {
        nullable = true;
        node =
          nonNull.length === 1 && isObject(nonNull[0])
            ? { ...nonNull[0], ...omit(node, key) }
            : { ...node, [key]: nonNull };
        continue;
      }
    }
    if (Array.isArray(node.type) && node.type.includes("null")) {
      nullable = true;
      const types = node.type.filter((t) => t !== "null");
      node = { ...node, type: types.length === 1 ? types[0] : types };
      continue;
    }
    break;
  }
  return { schema: node, nullable, refs: stack, cycleRef: null };
}

function mergeAllOf(
  spec: OpenApiDocument,
  schema: JsonObject,
  refs: string[],
): JsonObject {
  const properties: JsonObject = {};
  const required: string[] = [];
  let variants: unknown[] = [];
  const rest = omit(schema, "allOf");
  for (const part of schema.allOf as unknown[]) {
    const { schema: s } = resolve(spec, part, refs);
    if (isObject(s.properties)) Object.assign(properties, s.properties);
    if (Array.isArray(s.required)) required.push(...s.required.map(String));
    if (!variants.length) variants = variantsOf(s);
  }
  if (isObject(rest.properties)) Object.assign(properties, rest.properties);
  if (Array.isArray(rest.required)) required.push(...rest.required.map(String));
  return {
    type: "object",
    ...rest,
    properties,
    required,
    ...(variants.length && !variantsOf(rest).length ? { anyOf: variants } : {}),
  };
}

function refName(ref: string): string {
  return ref.split("/").pop() ?? "object";
}

function variantsOf(schema: JsonObject): unknown[] {
  if (Array.isArray(schema.anyOf)) return schema.anyOf;
  if (Array.isArray(schema.oneOf)) return schema.oneOf;
  return [];
}

function hasFields(schema: JsonObject): boolean {
  return (
    (isObject(schema.properties) &&
      Object.keys(schema.properties).length > 0) ||
    schema.type === "array" ||
    isObject(schema.additionalProperties) ||
    variantsOf(schema).length > 0
  );
}

function describeType(spec: OpenApiDocument, schema: JsonObject): string {
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "array") {
    const items = schema.items;
    if (isObject(items) && typeof items.$ref === "string") {
      return `${refName(items.$ref)}[]`;
    }
    const resolved = resolve(spec, items, []).schema;
    return `${variantsOf(resolved).length ? "object" : describeType(spec, resolved)}[]`;
  }
  if (typeof schema.type === "string") return schema.type;
  if (schema.const !== undefined) return typeof schema.const;
  if (Array.isArray(schema.enum)) return "enum";
  if (isObject(schema.properties)) return "object";
  return "any";
}

function variantLabel(spec: OpenApiDocument, v: unknown, i: number): string {
  if (isObject(v) && typeof v.title === "string") return v.title;
  if (isObject(v) && typeof v.$ref === "string") return refName(v.$ref);
  const { schema } = resolve(spec, v, []);
  if (typeof schema.title === "string") return schema.title;
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (!hasFields(schema)) return describeType(spec, schema);
  return discriminatorLabel(spec, schema) ?? `variant ${i + 1}`;
}

// Inline variants usually differ by one fixed-value field, like `type`.
function discriminatorLabel(
  spec: OpenApiDocument,
  schema: JsonObject,
): string | null {
  if (!isObject(schema.properties)) return null;
  const entries = Object.entries(schema.properties);
  entries.sort(([a], [b]) => Number(b === "type") - Number(a === "type"));
  for (const [key, prop] of entries) {
    const resolved = resolve(spec, prop, []).schema;
    const values =
      resolved.const !== undefined
        ? [resolved.const]
        : Array.isArray(resolved.enum)
          ? resolved.enum
          : [];
    if (values.length > 0 && values.length <= 3) {
      return `${key}: ${values.map((v) => JSON.stringify(v)).join(" | ")}`;
    }
  }
  return null;
}

const CONSTRAINT_KEYS = [
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "format",
  "pattern",
];

function notes(schema: JsonObject): string[] {
  const out: string[] = [];
  if (schema.const !== undefined)
    out.push(`const ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum)) {
    out.push(`enum ${schema.enum.map((v) => JSON.stringify(v)).join(", ")}`);
  }
  if (schema.default !== undefined) {
    out.push(`default ${JSON.stringify(schema.default)}`);
  }
  for (const k of CONSTRAINT_KEYS) {
    if (schema[k] !== undefined) out.push(`${k} ${String(schema[k])}`);
  }
  if (schema.deprecated === true) out.push("deprecated");
  if (typeof schema.description === "string" && schema.description.trim()) {
    out.push(
      `description ${schema.description.trim().replace(/\s*\n\s*/g, " ")}`,
    );
  }
  return out;
}

function field(
  spec: OpenApiDocument,
  lines: string[],
  name: string,
  raw: unknown,
  required: boolean,
  refs: string[],
  depth: number,
): void {
  const r = resolve(spec, raw, refs);
  if (r.cycleRef) {
    lines.push(`- ${name}: type ${refName(r.cycleRef)} (recursive)`);
    return;
  }
  const { schema } = r;
  const variants = variantsOf(schema);
  const nullSuffix = r.nullable ? " | null" : "";
  const head = variants.length
    ? `one of ${variants.map((v, i) => variantLabel(spec, v, i)).join(" | ")}${nullSuffix}`
    : `type ${describeType(spec, schema)}${nullSuffix}`;
  const parts = [head, ...(required ? ["required"] : []), ...notes(schema)];
  lines.push(`- ${name}: ${parts.join("; ")}`);
  if (depth < MAX_DEPTH) children(spec, lines, name, schema, r.refs, depth);
}

function children(
  spec: OpenApiDocument,
  lines: string[],
  name: string,
  schema: JsonObject,
  refs: string[],
  depth: number,
): void {
  const prefix = name ? `${name}.` : "";
  if (isObject(schema.properties)) {
    const req = new Set(
      Array.isArray(schema.required) ? schema.required.map(String) : [],
    );
    for (const [key, child] of Object.entries(schema.properties)) {
      field(
        spec,
        lines,
        `${prefix}${key}`,
        child,
        req.has(key),
        refs,
        depth + 1,
      );
    }
  }
  if (schema.type === "array" && schema.items !== undefined) {
    const r = resolve(spec, schema.items, refs);
    if (!r.cycleRef && variantsOf(r.schema).length) {
      field(spec, lines, `${name}[]`, schema.items, false, refs, depth + 1);
    } else if (!r.cycleRef && hasFields(r.schema)) {
      children(spec, lines, `${name}[]`, r.schema, r.refs, depth + 1);
    }
  }
  if (
    isObject(schema.additionalProperties) &&
    Object.keys(schema.additionalProperties).length > 0
  ) {
    field(
      spec,
      lines,
      `${name}{key}`,
      schema.additionalProperties,
      false,
      refs,
      depth + 1,
    );
  }
  variantsOf(schema).forEach((v, i) => {
    const r = resolve(spec, v, refs);
    if (r.cycleRef || !hasFields(r.schema)) return;
    const label = variantLabel(spec, v, i);
    const variantName = name ? `${name} (${label})` : `(${label})`;
    children(spec, lines, variantName, r.schema, r.refs, depth + 1);
  });
}

function renderSchema(spec: OpenApiDocument, raw: unknown): string[] {
  const lines: string[] = [];
  const r = resolve(spec, raw, []);
  if (!hasFields(r.schema)) {
    field(spec, lines, "(body)", raw, false, [], 0);
    return lines;
  }
  if (typeof r.schema.description === "string" && r.schema.description.trim()) {
    lines.push(r.schema.description.trim());
  }
  const variants = variantsOf(r.schema);
  if (r.schema.type === "array") {
    field(spec, lines, "(body)", raw, false, [], 0);
    return lines;
  }
  if (variants.length) {
    const labels = variants.map((v, i) => variantLabel(spec, v, i));
    lines.push(`One of: ${labels.join(" | ")}`);
  }
  children(spec, lines, "", r.schema, r.refs, 0);
  return lines;
}

// Parameters and response headers keep their description beside the schema.
function paramField(
  spec: OpenApiDocument,
  lines: string[],
  name: string,
  param: JsonObject,
): void {
  const schema: JsonObject = isObject(param.schema) ? { ...param.schema } : {};
  if (typeof param.description === "string" && param.description) {
    schema.description ??= param.description;
  }
  if (param.deprecated === true) schema.deprecated = true;
  field(spec, lines, name, schema, param.required === true, [], 0);
}

function renderParameters(spec: OpenApiDocument, params: unknown): string[] {
  if (!Array.isArray(params)) return [];
  const groups: Record<string, string[]> = {};
  for (const p of params) {
    const param = resolve(spec, p, []).schema;
    const where = typeof param.in === "string" ? param.in : "query";
    groups[where] ??= [];
    paramField(spec, groups[where], String(param.name), param);
  }
  const out: string[] = [];
  for (const where of ["path", "query", "header"]) {
    if (!groups[where]?.length) continue;
    const label = `${where[0].toUpperCase()}${where.slice(1)}`;
    out.push("", `## ${label} parameters`, ...groups[where]);
  }
  return out;
}

function renderContent(spec: OpenApiDocument, content: unknown): string[] {
  if (!isObject(content)) return [];
  const [mediaType, media] = Object.entries(content)[0] ?? [];
  if (!mediaType || !isObject(media)) return [];
  return [`Content type: ${mediaType}`, ...renderSchema(spec, media.schema)];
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
  const lines = [
    `# ${title}`,
    "",
    `${method.toUpperCase()} /api${found.path}`,
    `operationId: ${operationId}`,
  ];
  if (op.deprecated === true) {
    lines.push("Deprecated: prefer a newer endpoint for this resource.");
  }
  if (typeof op.description === "string" && op.description.trim()) {
    lines.push("", op.description.trim());
  }

  if (section !== "responses") {
    lines.push(...renderParameters(spec, op.parameters));
    const body = resolve(spec, op.requestBody, []).schema;
    if (isObject(body.content)) {
      lines.push(
        "",
        `## Request body${body.required === true ? " (required)" : ""}`,
      );
      lines.push(...renderContent(spec, body.content));
    }
  }

  if (section !== "request" && isObject(op.responses)) {
    lines.push("", "## Responses");
    for (const [status, raw] of Object.entries(op.responses)) {
      const response = resolve(spec, raw, []).schema;
      const desc =
        typeof response.description === "string"
          ? `: ${response.description}`
          : "";
      lines.push("", `### ${status}${desc}`);
      if (isObject(response.headers)) {
        lines.push("Headers:");
        for (const [name, header] of Object.entries(response.headers)) {
          paramField(spec, lines, name, resolve(spec, header, []).schema);
        }
      }
      lines.push(...renderContent(spec, response.content));
    }
  }

  return { title, content: lines.join("\n") };
}

function getModelSchema(
  spec: OpenApiDocument,
  name: string,
): JsonObject | null {
  const schemas = spec.components?.schemas;
  if (!isObject(schemas) || !isObject(schemas[name])) return null;
  return schemas[name];
}

export function getModelDescription(
  spec: OpenApiDocument,
  name: string,
): string | null {
  const schema = getModelSchema(spec, name);
  if (!schema) return null;
  return typeof schema.description === "string" ? schema.description : "";
}

export function renderModel(
  spec: OpenApiDocument,
  name: string,
): { title: string; content: string } | null {
  if (!getModelSchema(spec, name)) return null;
  const lines = [
    `# ${name}`,
    "",
    "Schema returned and accepted by the GrowthBook REST API.",
    "",
    ...renderSchema(spec, { $ref: `#/components/schemas/${name}` }),
  ];
  return { title: name, content: lines.join("\n") };
}
