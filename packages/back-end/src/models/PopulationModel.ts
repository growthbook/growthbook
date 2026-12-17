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
  DELETED_EXPERIMENT_PHASE,
  getExperimentStepViolations,
  getPopulationExperimentIds,
  getPopulationFactTableIds,
  getPopulationProjectViolations,
  getPopulationRuleViolations,
  isPopulationStepOfType,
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
    isPopulationStepOfType(step, "factTable")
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

  // Refuses a change to a Data Source's or fact table's Projects that would
  // leave a Population unable to use it. `projects` is undefined when the save
  // doesn't change them.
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
        (type === "datasource"
          ? population.datasource === dependency.id
          : getPopulationFactTableIds(population.steps).includes(
              dependency.id,
            )) &&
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

  // Phases are stored by position. Raw writes: the deleted phase's Populations
  // no longer pass validation, and a Population the caller can't read is
  // still fixed, like the experiment's snapshots.
  public async updateOnPhaseDelete(
    experimentId: string,
    phase: number,
  ): Promise<void> {
    const collection = this._dangerousGetCollection();
    const stepsPinnedTo = (phases: number | { $gt: number }) => ({
      filter: {
        organization: this.context.org.id,
        steps: {
          $elemMatch: {
            "source.type": "experimentExposure",
            "source.experimentId": experimentId,
            phase: phases,
          },
        },
      },
      arrayFilters: [
        {
          "step.source.type": "experimentExposure",
          "step.source.experimentId": experimentId,
          "step.phase": phases,
        },
      ],
    });

    // Before the shift, which would move a later pin onto this phase.
    const deleted = stepsPinnedTo(phase);
    await collection.updateMany(
      deleted.filter,
      {
        $set: {
          "steps.$[step].phase": DELETED_EXPERIMENT_PHASE,
          dateUpdated: new Date(),
        },
      },
      { arrayFilters: deleted.arrayFilters },
    );

    const later = stepsPinnedTo({ $gt: phase });
    await collection.updateMany(
      later.filter,
      {
        $inc: { "steps.$[step].phase": -1 },
        $set: { dateUpdated: new Date() },
      },
      { arrayFilters: later.arrayFilters },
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

    const factTables = await getFactTablesByIds(
      this.context,
      getPopulationFactTableIds(doc.steps),
    );
    // Only experiments the caller can read.
    const experiments = await getExperimentsByIds(
      this.context,
      getPopulationExperimentIds(doc.steps),
    );
    const violations = [
      ...getPopulationRuleViolations({
        datasource: doc.datasource,
        userIdTypes: doc.userIdTypes,
        steps: doc.steps,
        factTables,
      }),
      ...getExperimentStepViolations({
        steps: doc.steps,
        experiments,
        datasource,
        userIdTypes: doc.userIdTypes,
      }),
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
