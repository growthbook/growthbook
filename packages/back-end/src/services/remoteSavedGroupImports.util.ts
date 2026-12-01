// shortcut: the whole query result is held in memory, so exports are capped by
// member count. To go higher, stream rows to storage (see the RFC's Warehouse
// streaming tab).
export const MAX_POPULATION_EXPORT_MEMBERS = 500_000;

/**
 * A remote Saved Group CSV of the given ids. The first line is the attribute
 * name, which the parser reads as a header, so an id equal to it isn't
 * dropped. Every id is quoted, so ids containing commas stay one field.
 */
export function toMembersCsv(ids: unknown[], attributeKey: string): string {
  const lines = ids.map((id) => `"${String(id).replace(/"/g, '""')}"`);
  return [attributeKey, ...lines].join("\n") + "\n";
}
