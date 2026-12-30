import { readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { CrudAction, Spec } from "./spec";

const resourceValidator = z.strictObject({
  path: z.string().regex(/^\//),
  version: z.enum(["v1", "v2"]).optional(),
  defaults: z.record(z.string(), z.unknown()).optional(),
  serverDefaults: z.array(z.string()).optional(),
  sensitive: z.array(z.string()).optional(),
});
export type ResourceConfig = z.infer<typeof resourceValidator>;
export type Resources = Record<string, ResourceConfig>;

export function loadResources(
  file = path.join(__dirname, "resources.yaml"),
): Resources {
  return z
    .record(z.string(), resourceValidator)
    .parse(yaml.load(readFileSync(file, "utf8")));
}

// Collection operations sit at the resource's path, item operations one `{param}` below it.
export function resolveOperations(
  spec: Spec,
  { path: base, version = "v1" }: ResourceConfig,
): Partial<Record<CrudAction, string>> {
  const collection = `/${version}${base}`;
  const item = Object.keys(spec.paths).find(
    (p) =>
      p.startsWith(`${collection}/{`) &&
      /^\{\w+\}$/.test(p.slice(collection.length + 1)),
  );
  const find = (at: string | undefined, methods: string[]) =>
    methods
      .map(
        (method) =>
          at &&
          spec.paths[at]?.[method as keyof (typeof spec.paths)[string]]
            ?.operationId,
      )
      .find(Boolean) || undefined;
  const operations = {
    create: find(collection, ["post"]),
    list: find(collection, ["get"]),
    get: find(item, ["get"]),
    // Methods in order of preference.
    update: find(item, ["put", "patch", "post"]),
    delete: find(item, ["delete"]),
  };
  return Object.fromEntries(
    Object.entries(operations).filter(([, operationId]) => operationId),
  );
}
