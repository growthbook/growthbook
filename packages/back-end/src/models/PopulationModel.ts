import { isEqual } from "lodash";
import type { UpdateFilter } from "mongodb";
import { z } from "zod";
import {
  ApiPopulation,
  apiCreatePopulationBody,
  apiUpdatePopulationBody,
  FactTablePopulationStep,
  PopulationInterface,
  PopulationStep,
  SavedExperimentExposurePopulationStep,
  populationApiSpec,
  populationValidator,
} from "shared/validators";
import { CreateProps, UpdateProps } from "shared/types/base-model";
import type { PhaseMove } from "shared/experiments";
import {
  attachPopulationStepSource,
  findPopulationStepSourcesIn,
  getExperimentIds,
  getFactTableIds,
  getPopulationExperimentIds,
  getPopulationFactTableIds,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  splitPopulationStepsByType,
  hasPopulationSourceType,
  POPULATION_DEPENDENCY_LABELS,
  PopulationDependencyType,
  wouldPopulationLoseDependency,
} from "shared/populations";
import { getDataSourceById } from "back-end/src/models/DataSourceModel";
import { getFactTablesByIds } from "back-end/src/models/FactTableModel";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import {
  resolveOwnerEmails,
  resolveOwnerForCreate,
  resolveOwnerToUserId,
} from "back-end/src/services/owner";
import { applyPagination } from "back-end/src/util/handler";
import { promiseAllChunks } from "back-end/src/util/promise";
import { MakeModelClass } from "./BaseModel";

function withStepDefaults(
  steps: NonNullable<z.infer<typeof apiUpdatePopulationBody>["steps"]>,
): PopulationStep[] {
  return steps.map((step) =>
    hasPopulationSourceType(step, "factTable")
      ? { ...step, rowFilters: step.rowFilters ?? [] }
      : step,
  );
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

const populationUsesDependency: Record<
  PopulationDependencyType,
  (population: PopulationInterface, dependencyId: string) => boolean
> = {
  datasource: (population, id) => population.datasource === id,
  factTable: (population, id) =>
    getPopulationFactTableIds(population.steps).includes(id),
  experiment: (population, id) =>
    getPopulationExperimentIds(population.steps).includes(id),
};

export class PopulationModel extends BaseClass {
  // Every Population in the org, ignoring the caller's read permissions. Only
  // for authoritative dependency scans (blocking deletion of a fact table
  // column a Population reads, or a dependency's move out of its Projects), where
  // missing one the caller cannot read would let the change through. Never
  // return these to the caller.
  public async dangerousGetAllForDependencyScan(): Promise<
    PopulationInterface[]
  > {
    return this._find({}, { bypassReadPermissionChecks: true });
  }

  // Refuses a change to a dependency's Projects that would leave a Population
  // unable to use it. `projects` is undefined when the save doesn't change them.
  public async assertDependencyProjectsChangeAllowed(
    type: PopulationDependencyType,
    dependency: { id: string; projects?: string[] },
    projects: string[] | undefined,
  ): Promise<void> {
    const previousProjects = dependency.projects ?? [];
    if (!projects || isEqual(previousProjects, projects)) return;
    const populations = await this.dangerousGetAllForDependencyScan();
    const losesDependency = populations.some(
      (population) =>
        populationUsesDependency[type](population, dependency.id) &&
        wouldPopulationLoseDependency(population, previousProjects, projects),
    );
    // Never name a Population the caller may not be able to read.
    if (losesDependency) {
      const label = POPULATION_DEPENDENCY_LABELS[type];
      this.context.throwBadRequestError(
        `A Population that uses this ${label} is in a Project the ${label} would no longer be in. Change that Population's Projects first.`,
      );
    }
  }

  // Each loads only what the caller can read: the rules report the rest as
  // missing.
  public async loadFactTables(steps: FactTablePopulationStep[]) {
    return getFactTablesByIds(this.context, getFactTableIds(steps));
  }

  public async loadExperiments(steps: SavedExperimentExposurePopulationStep[]) {
    return getExperimentsByIds(this.context, getExperimentIds(steps));
  }

  private async loadSourcesWithSteps(steps: PopulationStep[]) {
    const byType = splitPopulationStepsByType(steps);
    const [factTables, experiments] = await Promise.all([
      this.loadFactTables(byType.factTable),
      this.loadExperiments(byType.experimentExposure),
    ]);
    const sources = findPopulationStepSourcesIn({ factTables, experiments });
    return {
      factTables,
      experiments,
      stepsWithSources: steps.map((step) =>
        attachPopulationStepSource(step, sources),
      ),
    };
  }

  public async loadStepSources(steps: PopulationStep[]) {
    return (await this.loadSourcesWithSteps(steps)).stepsWithSources;
  }

  // Phases are stored by position. Raw writes: a Population pinned to a
  // deleted phase no longer passes validation, and one the caller can't read
  // is still fixed, like the experiment's snapshots.
  public async movePinnedPhases(
    experimentId: string,
    moves: PhaseMove[],
  ): Promise<void> {
    if (!moves.length) return;
    const pinnedStep = (prefix: string, phase: object | number) => ({
      [`${prefix}source.type`]: "experimentExposure",
      [`${prefix}source.experimentId`]: experimentId,
      [`${prefix}phase`]: phase,
    });
    // One write, so a pin isn't moved again by a later move.
    await this._dangerousGetCollection().updateMany(
      {
        organization: this.context.org.id,
        steps: {
          $elemMatch: pinnedStep("", { $in: moves.map((m) => m.from) }),
        },
      },
      {
        $set: {
          ...Object.fromEntries(
            moves.map(({ to }, i) => [`steps.$[move${i}].phase`, to]),
          ),
          dateUpdated: new Date(),
        },
      },
      {
        arrayFilters: moves.map(({ from }, i) => pinnedStep(`move${i}.`, from)),
      },
    );
  }

  // Both ignore read permissions, so a Population the caller can't read still
  // needs delete permission and isn't left behind.
  public async projectHasPopulations(projectId: string): Promise<boolean> {
    return (await this._countDocuments({ projects: [projectId] })) > 0;
  }

  public async deleteAllPopulationsForAProject(
    projectId: string,
  ): Promise<void> {
    const populations = await this._find(
      { projects: [projectId] },
      { bypassReadPermissionChecks: true },
    );
    await promiseAllChunks(
      populations.map((population) => () => this.delete(population)),
      5,
    );
  }

  // A raw write, like Saved Groups': a model save would re-check sources that
  // may still list the deleted Project.
  public async removeProjectIdFromAll(
    projectId: string,
    { skipIfOnlyProject }: { skipIfOnlyProject: boolean },
  ): Promise<void> {
    const pullOperation: UpdateFilter<PopulationInterface> = {
      projects: projectId,
    };
    await this._dangerousGetCollection().updateMany(
      {
        organization: this.context.org.id,
        projects: {
          $eq: projectId,
          ...(skipIfOnlyProject && { $ne: [projectId] }),
        },
      },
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

    const { factTables, experiments, stepsWithSources } =
      await this.loadSourcesWithSteps(doc.steps);
    const violations = [
      ...getPopulationRuleViolations(
        { userIdTypes: doc.userIdTypes, steps: stepsWithSources },
        datasource,
      ),
      ...getPopulationProjectViolations({
        population: doc,
        previous: previousDoc ?? null,
        datasource,
        factTables,
        experiments,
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
