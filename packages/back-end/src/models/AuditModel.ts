import mongoose, { QueryFilter, QueryOptions } from "mongoose";
import { omit, pick } from "lodash";
import { historyEntityTypes } from "shared/constants";
import { AuditInterface, EntityType } from "shared/types/audit";
import { OrganizationInterface } from "shared/types/organization";
import {
  removeMongooseFields,
  ToInterface,
} from "back-end/src/util/mongo.util";
import { generateId } from "back-end/src/util/uuid";
import {
  DateCursor,
  dateCursorFilter,
  getNextDateCursor,
} from "back-end/src/util/dateCursor";

const auditSchema = new mongoose.Schema({
  id: {
    type: String,
    unique: true,
  },
  organization: {
    type: String,
    index: true,
  },
  user: {
    _id: false,
    id: String,
    email: String,
    name: String,
    apiKey: String,
    requestedBy: {
      _id: false,
      id: String,
      name: String,
      email: String,
    },
    assumedRole: Boolean,
  },
  reason: String,
  event: String,
  entity: {
    _id: false,
    object: String,
    id: String,
    name: String,
  },
  parent: {
    _id: false,
    object: String,
    id: String,
  },
  details: String,
  dateCreated: Date,
});

// History queries otherwise scan the org's entire audit log and sort in memory.
auditSchema.index({
  organization: 1,
  "entity.object": 1,
  "entity.id": 1,
  dateCreated: -1,
});
auditSchema.index({
  organization: 1,
  "parent.object": 1,
  "parent.id": 1,
  dateCreated: -1,
});
auditSchema.index({ organization: 1, "user.id": 1, dateCreated: -1 });
auditSchema.index(
  { organization: 1, "user.requestedBy.id": 1, dateCreated: -1 },
  { partialFilterExpression: { "user.requestedBy.id": { $exists: true } } },
);
// Activity page filters by type alone, so the indexes above can't sort it.
auditSchema.index({ organization: 1, "entity.object": 1, dateCreated: -1 });
auditSchema.index({ organization: 1, "parent.object": 1, dateCreated: -1 });

type AuditDocument = mongoose.Document & AuditInterface;

const AuditModel = mongoose.model<AuditInterface>("Audit", auditSchema);

// Revision audits keep who, what and when, never contents: a revision's
// snapshot and changes are read-gated by its entity, and audit history isn't.
const REVISION_AUDIT_FIELDS = [
  "id",
  "organization",
  "authorId",
  "version",
  "status",
  "revertedFrom",
  "reviewCycle",
  "resolution",
  "dateCreated",
  "dateUpdated",
];

export function revisionAuditDetails(doc: object): object {
  const source = doc as Record<string, unknown>;
  const details: Record<string, unknown> = pick(source, REVISION_AUDIT_FIELDS);
  const target = source.target as { type?: string; id?: string } | undefined;
  if (target) details.target = { type: target.type, id: target.id };
  return details;
}

// An SDK connection's audit entry, without the keys that decrypt its payload
// and sign its proxy requests.
export function sdkConnectionAuditDetails(doc: object): object {
  const { proxy, ...rest } = omit(doc as { proxy?: object }, "encryptionKey");
  return proxy ? { ...rest, proxy: omit(proxy, "signingKey") } : rest;
}

// Saved query result rows can hold personal data and expire after 30 days;
// audit entries don't.
export function savedQueryAuditDetails(doc: object): object {
  return omit(doc, "results");
}

// An invite's key is enough to join with the invited role.
function organizationAuditDetails(doc: object): object {
  const { invites, licenseKey } = doc as Partial<OrganizationInterface>;
  return {
    ...doc,
    ...(invites && { invites: invites.map((i) => omit(i, "key")) }),
    ...(licenseKey && { licenseKey: `…${licenseKey.slice(-4)}` }),
  };
}

// `credentials` holds the installation's Vercel access token.
function vercelIntegrationAuditDetails(doc: object): object {
  return omit(doc, "upsertData.payload.credentials");
}

function ssoConnectionAuditDetails(doc: object): object {
  return omit(doc, "clientSecret");
}

// `config` holds the encrypted warehouse credentials.
function eventForwarderConfigAuditDetails(doc: object): object {
  return omit(doc, "config");
}

// What each entity's audit entries may hold. Applied as entries are written
// and again as they're read, which covers the ones stored before it existed.
const AUDIT_DETAILS: Record<string, (doc: object) => object> = {
  revision: revisionAuditDetails,
  "sdk-connection": sdkConnectionAuditDetails,
  savedQuery: savedQueryAuditDetails,
  organization: organizationAuditDetails,
  vercelNativeIntegration: vercelIntegrationAuditDetails,
  ssoConnection: ssoConnectionAuditDetails,
  eventForwarderConfig: eventForwarderConfigAuditDetails,
};

export function scrubAuditDetails(entity: string, details: string): string {
  const project = AUDIT_DETAILS[entity];
  if (!project || !details) return details;
  try {
    const parsed = JSON.parse(details) as Record<string, unknown>;
    for (const side of ["pre", "post"]) {
      const doc = parsed[side];
      // Environment changes are filed under the organization as plain lists
      if (doc && typeof doc === "object" && !Array.isArray(doc)) {
        parsed[side] = project(doc);
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return "";
  }
}

const toInterface: ToInterface<AuditInterface> = (doc) => {
  const audit = removeMongooseFields(doc);
  // Legacy audit docs may be missing the user field entirely
  if (!audit.user) {
    audit.user = { id: "", email: "", name: "Unknown" };
  }
  if (audit.entity?.object && audit.details) {
    audit.details = scrubAuditDetails(audit.entity.object, audit.details);
  }
  return audit;
};

// Saved query entries from before this change can hold 1-2 MB of rows each,
// so their details are read a few at a time
const SCRUB_DETAILS_GROUP_SIZE = 10;

// Where a sweep resumes: entries at `date` whose ids are in `ids` are done
export type AuditSweepCursor = { date: string; ids: string[] };

// Rewrites the given orgs' saved query entries stored before their results
// were left out. Pages by dateCreated on the org + type index, so a sweep
// reads only those orgs' saved query entries; `ids` breaks ties at the page
// edge. Each batch holds at most SCRUB_DETAILS_GROUP_SIZE details in memory.
// The caller keeps the cursor.
export async function dangerousScrubStoredSavedQueryAuditResults(
  organizations: string[],
  limit: number,
  after: AuditSweepCursor | null,
): Promise<{
  scanned: number;
  scrubbed: number;
  next: AuditSweepCursor | null;
}> {
  const page = await AuditModel.collection
    .find(
      {
        organization: { $in: organizations },
        "entity.object": "savedQuery",
        dateCreated: { $gte: after ? new Date(after.date) : new Date(0) },
        ...(after?.ids.length
          ? {
              _id: {
                $nin: after.ids.map((id) => new mongoose.Types.ObjectId(id)),
              },
            }
          : {}),
      },
      {
        projection: { _id: 1, dateCreated: 1 },
        sort: { dateCreated: 1 },
        limit,
      },
    )
    .toArray();
  const savedQueryIds = page.map((doc) => doc._id);

  let scrubbed = 0;
  for (let i = 0; i < savedQueryIds.length; i += SCRUB_DETAILS_GROUP_SIZE) {
    const group = await AuditModel.collection
      .find(
        {
          _id: { $in: savedQueryIds.slice(i, i + SCRUB_DETAILS_GROUP_SIZE) },
          // A top-level key, not an escaped string inside a name or SQL
          details: { $regex: '[{,]"results":' },
        },
        { projection: { _id: 1, details: 1 } },
      )
      .toArray();
    const updates = group.flatMap((doc) => {
      const details = scrubAuditDetails("savedQuery", doc.details);
      return details === doc.details
        ? []
        : [
            {
              updateOne: {
                filter: { _id: doc._id },
                update: { $set: { details } },
              },
            },
          ];
    });
    if (updates.length) await AuditModel.collection.bulkWrite(updates);
    scrubbed += updates.length;
  }

  if (!page.length) return { scanned: 0, scrubbed, next: after };
  const date: Date = page[page.length - 1].dateCreated;
  const ids = page
    .filter((doc) => doc.dateCreated.getTime() === date.getTime())
    .map((doc) => doc._id.toHexString());
  const sameDate = after && new Date(after.date).getTime() === date.getTime();
  return {
    scanned: page.length,
    scrubbed,
    next: {
      date: date.toISOString(),
      ids: sameDate ? [...after.ids, ...ids] : ids,
    },
  };
}

export type AuditHistoryFilters = {
  auditId?: string;
  event?: string;
  before?: DateCursor | null;
  excludeIds?: string[];
};

// Audits of one entity (or every entity of the type), matched as the entity itself or as its parent.
function historyQuery(
  organization: string,
  side: "entity" | "parent",
  type: EntityType,
  id: string | undefined,
  { auditId, event, before, excludeIds }: AuditHistoryFilters = {},
): QueryFilter<AuditDocument> {
  const idMatch = {
    ...(id ? { $eq: id } : {}),
    ...(excludeIds?.length ? { $nin: excludeIds } : {}),
  };
  return {
    organization,
    [`${side}.object`]: type,
    ...(Object.keys(idMatch).length ? { [`${side}.id`]: idMatch } : {}),
    ...(auditId ? { id: { $eq: auditId } } : {}),
    ...(event ? { event } : {}),
    ...dateCursorFilter(before),
  } as QueryFilter<AuditDocument>; // `event` is a caller-supplied string
}

export async function insertAudit(
  data: Omit<AuditInterface, "id">,
  // A fixed id makes the insert idempotent: a repeat fails as a duplicate key.
  id: string = generateId("aud_"),
): Promise<AuditInterface> {
  // Omit<> over the AuditInterface union drops its event/entity pairing; re-adding id restores the shape.
  const auditDoc = await AuditModel.create({
    ...data,
    ...(data.details && {
      details: scrubAuditDetails(data.entity.object, data.details),
    }),
    id,
  } as AuditInterface);
  return toInterface(auditDoc);
}

// Filter in memory: the user indexes lack entity.object, so a query filter reads past the scan cap.
const HISTORY_TYPES = new Set<string>(historyEntityTypes);
const HISTORY_ITEMS_MAX = 50;
const HISTORY_SCAN_MAX = 1000;

// The items a member acted on most recently, directly or through a key that
// named them: each item once, at its latest action, so repeated edits to one
// item don't crowd out the rest. Reads stop once enough items are found.
export async function findRecentAuditByUserIdAndOrganization(
  userId: string,
  organization: string,
): Promise<Omit<AuditInterface, "details">[]> {
  const cursor = AuditModel.find({
    // `organization` in each branch, so each can use its own index.
    $or: [
      { organization, "user.id": userId },
      {
        organization,
        "user.requestedBy.id": userId,
        "user.assumedRole": true,
      },
    ],
  })
    .select("-details")
    .sort({ dateCreated: -1 })
    // shortcut: an item last touched before the newest 1,000 actions
    // is left out; page by date if a caller needs older items.
    .limit(HISTORY_SCAN_MAX)
    .batchSize(HISTORY_ITEMS_MAX)
    .cursor();

  const latest = new Map<string, Omit<AuditInterface, "details">>();
  try {
    for await (const doc of cursor) {
      if (!HISTORY_TYPES.has(doc.entity.object)) continue;
      const key = `${doc.entity.object}:${doc.entity.id}`;
      if (!latest.has(key)) latest.set(key, toInterface(doc));
      if (latest.size >= HISTORY_ITEMS_MAX) break;
    }
  } finally {
    await cursor.close();
  }
  return [...latest.values()];
}

export async function findAuditByOrganization(
  organization: string,
  options?: QueryOptions,
): Promise<AuditInterface[]> {
  const auditDocs = await AuditModel.find(
    {
      organization,
    },
    options,
  );
  return auditDocs.map((doc) => toInterface(doc));
}

export async function findAuditByEntity(
  organization: string,
  type: EntityType,
  id: string,
  options?: QueryOptions,
  filters?: AuditHistoryFilters,
): Promise<AuditInterface[]> {
  const auditDocs = await AuditModel.find(
    historyQuery(organization, "entity", type, id, filters),
    null,
    options,
  );
  return auditDocs.map((doc) => toInterface(doc));
}

export async function findAuditByEntityList(
  organization: string,
  type: EntityType,
  ids: string[],
  customFilter?: QueryFilter<AuditDocument>,
  options?: QueryOptions,
): Promise<AuditInterface[]> {
  const auditDocs = await AuditModel.find(
    {
      organization,
      "entity.object": type,
      "entity.id": {
        $in: ids,
      },
      ...customFilter,
    },
    null,
    options,
  );
  return auditDocs.map((doc) => toInterface(doc));
}

export async function countAuditByEntity(
  organization: string,
  type: EntityType,
  id: string,
  filters?: AuditHistoryFilters,
): Promise<number> {
  return await AuditModel.countDocuments(
    historyQuery(organization, "entity", type, id, filters),
  );
}

export async function dangerousDeleteAuditByEntityType(
  organization: string,
  type: EntityType,
): Promise<number> {
  const { deletedCount } = await AuditModel.deleteMany({
    organization,
    "entity.object": type,
  });
  return deletedCount;
}

// Which audited keys were personal access tokens and which org keys. Their
// audits record a token's owner as `userId`, null for an org key; older audits
// record neither, so those keys are in `all` only.
export async function getAuditedApiKeyKinds(organization: string) {
  const ids = async (details?: string): Promise<string[]> =>
    AuditModel.distinct("entity.id", {
      organization,
      "entity.object": "apiKey",
      ...(details && { details: { $regex: details } }),
    });
  const [all, tokens, orgKeys] = await Promise.all([
    ids(),
    ids('"userId":"'),
    ids('"userId":null'),
  ]);
  return { all, tokens: new Set(tokens), orgKeys: new Set(orgKeys) };
}

// A page of audits newest first, with the total that matches the filters on any page.
export async function getAuditHistory(
  organization: string,
  type: EntityType,
  id: string | undefined,
  limit: number,
  filters: AuditHistoryFilters = {},
) {
  const countFilters = { ...filters, before: undefined };
  const query = (side: "entity" | "parent", f: AuditHistoryFilters) =>
    historyQuery(organization, side, type, id, f);
  const page = { limit, sort: { dateCreated: -1 as const } };

  const [entityCount, parentCount, entityDocs, parentDocs] = await Promise.all([
    AuditModel.countDocuments(query("entity", countFilters)),
    AuditModel.countDocuments(query("parent", countFilters)),
    AuditModel.find(query("entity", filters), null, page),
    AuditModel.find(query("parent", filters), null, page),
  ]);

  const events = [...entityDocs, ...parentDocs]
    .map((doc) => toInterface(doc))
    .sort((a, b) => b.dateCreated.getTime() - a.dateCreated.getTime())
    .slice(0, limit);

  return {
    events,
    total: entityCount + parentCount,
    nextCursor: getNextDateCursor(events, limit, filters.before),
  };
}
