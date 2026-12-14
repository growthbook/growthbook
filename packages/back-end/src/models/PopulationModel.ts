import { isEqual, upperFirst } from "lodash";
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
import { isSavedGroupAvailableForProjects } from "shared/util";
import {
  getPopulationFactTableIds,
  getPopulationRuleViolations,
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

    const factTableIds = getPopulationFactTableIds(doc.steps);
    const factTables = await getFactTablesByIds(this.context, factTableIds);
    const violations = getPopulationRuleViolations({
      datasource: doc.datasource,
      userIdTypes: doc.userIdTypes,
      steps: doc.steps,
      factTables,
    });
    if (violations.length) {
      this.context.throwBadRequestError(violations.join(" "));
    }

    // Like Dimensions, an unchanged scope is left alone so existing
    // Populations stay editable.
    const scopeChanged =
      !previousDoc ||
      !isEqual(previousDoc.projects ?? [], doc.projects ?? []) ||
      !isEqual(getPopulationFactTableIds(previousDoc.steps), factTableIds);
    if (!scopeChanged) return;
    // The rule a Feature Flag uses to reference a Saved Group
    const outside = [
      ...(isSavedGroupAvailableForProjects(datasource, doc.projects ?? [])
        ? []
        : [`Data Source "${datasource.name}"`]),
      ...factTables
        .filter(
          (ft) => !isSavedGroupAvailableForProjects(ft, doc.projects ?? []),
        )
        .map((ft) => `fact table "${ft.name}"`),
    ];
    if (outside.length) {
      this.context.throwBadRequestError(
        `${upperFirst(outside.join(" and "))} must be in every Project this Population is in.`,
      );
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
