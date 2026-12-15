import { isEqual } from "lodash";
import type { UpdateFilter } from "mongodb";
import { z } from "zod";
import {
  ApiPopulation,
  apiCreatePopulationBody,
  apiUpdatePopulationBody,
  PopulationInterface,
  PopulationStep,
  populationApiSpec,
  populationValidator,
} from "shared/validators";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import {
  getPopulationFactTableIds,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  POPULATION_SOURCE_LABELS,
  PopulationSourceType,
  wouldSourceProjectsChangeStrandPopulation,
} from "shared/populations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTablesByIds } from "back-end/src/models/FactTableModel";
import {
  resolveOwnerEmails,
  resolveOwnerForCreate,
  resolveOwnerToUserId,
} from "back-end/src/services/owner";
import { applyPagination } from "back-end/src/util/handler";
import { MakeModelClass } from "./BaseModel";

function withStepDefaults(
  steps: NonNullable<z.infer<typeof apiUpdatePopulationBody>["steps"]>,
): PopulationStep[] {
  return steps.map((step) => ({
    ...step,
    rowFilters: step.rowFilters ?? [],
  }));
}

const BaseClass = MakeModelClass({
  schema: populationValidator,
  collectionName: "populations",
  idPrefix: "pop_",
  auditLog: {
    entity: "population",
    createEvent: "population.create",
    updateEvent: "population.update",
    deleteEvent: "population.delete",
  },
  globallyUniquePrimaryKeys: false,
  readonlyFields: ["datasource"],
  apiConfig: {
    modelKey: "populations",
    openApiSpec: populationApiSpec,
  },
});

export class PopulationModel extends BaseClass {
  // Every Population in the org, ignoring the caller's read permissions. Only
  // for authoritative dependency scans (blocking deletion of a fact table
  // column a Population reads), where missing one the caller cannot read would
  // let the delete through. Never return these to the caller.
  public async dangerousGetAllForDependencyScan(): Promise<
    PopulationInterface[]
  > {
    return this._find({}, { bypassReadPermissionChecks: true });
  }

  // Every Population in the org that uses this Data Source or fact table,
  // ignoring the caller's read permissions, for the same reason as above.
  private async dangerousGetAllUsingSource(
    type: PopulationSourceType,
    id: string,
  ): Promise<PopulationInterface[]> {
    return this._find(
      type === "datasource"
        ? { datasource: id }
        : ({ "steps.source.factTableId": id } as Parameters<
            typeof this._find
          >[0]),
      { bypassReadPermissionChecks: true },
    );
  }

  // Refuses a change to a Data Source's or fact table's Projects that would
  // leave a Population unable to use it.
  public async assertSourceProjectsChangeAllowed(source: {
    type: PopulationSourceType;
    id: string;
    previousProjects: string[];
    projects: string[];
  }): Promise<void> {
    if (isEqual(source.previousProjects, source.projects)) return;
    const populations = await this.dangerousGetAllUsingSource(
      source.type,
      source.id,
    );
    const strands = populations.some((population) =>
      wouldSourceProjectsChangeStrandPopulation(
        population,
        source.previousProjects,
        source.projects,
      ),
    );
    // Never name a Population the caller may not be able to read.
    if (strands) {
      const label = POPULATION_SOURCE_LABELS[source.type];
      this.context.throwBadRequestError(
        `A Population that uses this ${label} is in a Project the ${label} would no longer be in. Change that Population's Projects first.`,
      );
    }
  }

  // On Project delete, drop it from every Population. A raw write, like Saved
  // Groups': a model save would re-check sources that may still list the
  // deleted Project.
  public async removeProjectIdFromAll(projectId: string): Promise<void> {
    const pullOperation: UpdateFilter<PopulationInterface> = {
      projects: projectId,
    };
    await this._dangerousGetCollection().updateMany(
      { organization: this.context.org.id, projects: projectId },
      { $pull: pullOperation },
    );
  }

  public override async handleApiList(
    req: Parameters<InstanceType<typeof BaseClass>["handleApiList"]>[0],
  ) {
    // Sort before slicing so a page boundary doesn't move between requests.
    const populations = (await this.getAll()).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    const { filtered, returnFields } = applyPagination(populations, req.query);
    // The list response schema replaces the default `{ populations: T[] }`
    // wrapper, so this returns the whole body. The base method's type still
    // describes the unwrapped array.
    return {
      populations: await resolveOwnerEmails(
        filtered.map((doc) => this.toApiInterface(doc)),
        this.context,
      ),
      ...returnFields,
    } as unknown as Awaited<
      ReturnType<InstanceType<typeof BaseClass>["handleApiList"]>
    >;
  }

  protected canRead(doc: PopulationInterface): boolean {
    return this.context.permissions.canReadMultiProjectResource(doc.projects);
  }
  protected canCreate(doc: PopulationInterface): boolean {
    return this.context.permissions.canCreatePopulation(doc);
  }
  protected canUpdate(
    existing: PopulationInterface,
    updates: UpdateProps<PopulationInterface>,
  ): boolean {
    return this.context.permissions.canUpdatePopulation(existing, updates);
  }
  protected canDelete(doc: PopulationInterface): boolean {
    return this.context.permissions.canDeletePopulation(doc);
  }

  protected async customValidation(
    doc: PopulationInterface,
    previousDoc?: PopulationInterface,
  ): Promise<void> {
    const datasource = await getDataSourceById(this.context, doc.datasource);
    if (!datasource) {
      this.context.throwBadRequestError(
        `Data Source ${doc.datasource} not found.`,
      );
    }

    const factTables = await getFactTablesByIds(
      this.context,
      getPopulationFactTableIds(doc.steps),
    );
    const violations = [
      ...getPopulationRuleViolations({
        datasource: doc.datasource,
        userIdTypes: doc.userIdTypes,
        steps: doc.steps,
        factTables,
      }),
      ...getPopulationProjectViolations({
        population: doc,
        previous: previousDoc ?? null,
        datasource,
        factTables,
      }),
    ];
    if (violations.length) {
      this.context.throwBadRequestError(violations.join(" "));
    }
  }

  protected async processApiCreateBody(
    rawBody: unknown,
  ): Promise<CreateProps<PopulationInterface>> {
    const body = apiCreatePopulationBody.parse(rawBody);
    return {
      ...body,
      description: body.description ?? "",
      owner: await resolveOwnerForCreate(body.owner, this.context, {
        strict: true,
      }),
      projects: body.projects ?? [],
      steps: withStepDefaults(body.steps),
    };
  }

  protected async processApiUpdateBody(
    rawBody: unknown,
  ): Promise<UpdateProps<PopulationInterface>> {
    const { owner, steps, ...body } = apiUpdatePopulationBody.parse(rawBody);
    let resolvedOwner: string | undefined;
    if (owner !== undefined) {
      resolvedOwner = await resolveOwnerToUserId(owner, this.context, {
        strict: true,
      });
      if (!resolvedOwner) {
        this.context.throwBadRequestError("`owner` cannot be empty.");
      }
    }
    return {
      ...body,
      ...(resolvedOwner && { owner: resolvedOwner }),
      ...(steps && { steps: withStepDefaults(steps) }),
    };
  }

  protected toApiInterface(doc: PopulationInterface): ApiPopulation {
    return {
      id: doc.id,
      dateCreated: doc.dateCreated.toISOString(),
      dateUpdated: doc.dateUpdated.toISOString(),
      projects: doc.projects ?? [],
      owner: doc.owner,
      name: doc.name,
      description: doc.description,
      datasource: doc.datasource,
      userIdTypes: doc.userIdTypes,
      steps: doc.steps,
    };
  }
}
