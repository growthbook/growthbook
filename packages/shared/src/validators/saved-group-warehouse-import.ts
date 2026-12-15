import { z } from "zod";
import { baseSchema } from "./base-model";
import { queryPointerValidator } from "./queries";
import { explorationDateRangeValidator } from "./product-analytics";
import { populationStepValidator } from "./population";

/** What a warehouse import reads. Populations are the only source for now. */
export const savedGroupWarehouseImportSourceValidator = z.strictObject({
  type: z.literal("population"),
  populationId: z.string(),
  // One of the Population's `userIdTypes`; its IDs fill the group's attribute
  unit: z.string(),
  dateRange: explorationDateRangeValidator,
});

export type SavedGroupWarehouseImportSource = z.infer<
  typeof savedGroupWarehouseImportSourceValidator
>;

/**
 * One import of a Population's members into a remote Saved Group. Its query
 * writes the members to the group's staging location, and a successful import
 * hands that file to the upload pipeline as the group's next version.
 */
export const savedGroupWarehouseImportValidator = baseSchema.safeExtend({
  savedGroupId: z.string(),
  createdBy: z.string(),
  source: savedGroupWarehouseImportSourceValidator.safeExtend({
    // The UTC dates the range resolved to when the import was requested
    dateStart: z.string(),
    dateEnd: z.string(),
    // The definition at import time, since the Population can be edited later
    populationSnapshot: z.array(populationStepValidator),
  }),
  // Where the query stages the members CSV for the hand-off. The upload
  // pipeline deletes it on success; a failed import deletes it itself.
  stagingKey: z.string(),
  // Shown on the Saved Group's upload list
  fileName: z.string(),
  queries: z.array(queryPointerValidator),
  runStarted: z.date().nullable(),
  // Set when the run starts publishing its version. The one-hour limit no
  // longer applies, so a published version never belongs to a failed import.
  publishStarted: z.date().nullable(),
  // running -> success | error. Both are final, and a group has at most one
  // running import: the lock on starting another.
  status: z.enum(["running", "success", "error"]),
  // Renewed by the process doing the import while it runs. A running import
  // whose heartbeat has gone stale belongs to a process that died.
  heartbeat: z.date(),
  error: z.string().nullable(),
  memberCount: z.number().int().nonnegative().nullable(),
  // The group's upload version created from the import, set when it succeeds
  uploadVersion: z.number().int().positive().nullable(),
});

export type SavedGroupWarehouseImportInterface = z.infer<
  typeof savedGroupWarehouseImportValidator
>;

/**
 * What clients see of an import: enough to poll it and show its result. Fields
 * are listed, not omitted, so a new stored field stays internal until added.
 */
export const savedGroupWarehouseImportResponseValidator =
  savedGroupWarehouseImportValidator
    .pick({
      id: true,
      savedGroupId: true,
      dateCreated: true,
      createdBy: true,
      fileName: true,
      runStarted: true,
      status: true,
      error: true,
      memberCount: true,
      uploadVersion: true,
    })
    .safeExtend({
      source: savedGroupWarehouseImportValidator.shape.source.omit({
        populationSnapshot: true,
      }),
    });

export type SavedGroupWarehouseImportResponse = z.infer<
  typeof savedGroupWarehouseImportResponseValidator
>;

export const postSavedGroupWarehouseImportBodyValidator = z.strictObject({
  source: savedGroupWarehouseImportSourceValidator,
});
