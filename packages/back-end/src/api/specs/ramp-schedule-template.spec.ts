import { z } from "zod";
import {
  apiRampTemplateMonitoringConfigInput,
  apiRampScheduleTemplateValidator,
  apiTemplateRampStep,
  lockdownConfigSchema,
  templateEndPatchValidator,
} from "shared/validators";
import { OpenApiModelSpec } from "shared/api-model";

export const rampScheduleTemplateApiSpec = {
  modelSingular: "rampScheduleTemplate",
  modelPlural: "rampScheduleTemplates",
  pathBase: "/ramp-schedule-templates",
  apiInterface: apiRampScheduleTemplateValidator,
  schemas: {
    createBody: z.object({
      name: z.string(),
      steps: z.array(apiTemplateRampStep),
      endPatch: templateEndPatchValidator.optional(),
      official: z.boolean().optional(),
      monitoringConfig: apiRampTemplateMonitoringConfigInput.nullish(),
      lockdownConfig: lockdownConfigSchema.optional(),
      order: z
        .number()
        .optional()
        .describe(
          "Display order within the org (lower sorts first). Omit to append to the end.",
        ),
    }),
    updateBody: z.object({
      name: z.string().optional(),
      steps: z.array(apiTemplateRampStep).optional(),
      endPatch: templateEndPatchValidator.optional(),
      official: z.boolean().optional(),
      monitoringConfig: apiRampTemplateMonitoringConfigInput.nullish(),
      lockdownConfig: lockdownConfigSchema.optional(),
      order: z
        .number()
        .optional()
        .describe("Display order within the org (lower sorts first)."),
    }),
  },
  includeDefaultCrud: true,
  confirmation: {
    create: ["other.write"],
    update: ["other.write"],
    delete: ["other.write"],
  },
  navDescription: "Reusable step configurations for ramp schedules.",
  navAfterTag: "ramp-schedules",
} satisfies OpenApiModelSpec;
export default rampScheduleTemplateApiSpec;
