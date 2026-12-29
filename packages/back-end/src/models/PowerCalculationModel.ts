import { PowerCalculationInterface } from "shared/types/power-calculation";
import { powerCalculationValidator } from "shared/validators";
import { MakeModelClass } from "./BaseModel";

export const POWER_CALCULATION_EXPERIMENT_INDEX = "org_experiment_unique";

const BaseClass = MakeModelClass({
  schema: powerCalculationValidator,
  collectionName: "powercalculations",
  idPrefix: "powcalc_",
  auditLog: {
    entity: "powerCalculation",
    createEvent: "powerCalculation.create",
    updateEvent: "powerCalculation.update",
    deleteEvent: "powerCalculation.delete",
  },
  globallyUniquePrimaryKeys: false,
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        dateCreated: -1,
      },
    },
    {
      // At most one calculation per experiment. Calculations that are not
      // linked to an experiment are left out of the index.
      fields: {
        organization: 1,
        experimentId: 1,
      },
      unique: true,
      name: POWER_CALCULATION_EXPERIMENT_INDEX,
      partialFilterExpression: { experimentId: { $exists: true } },
    },
  ],
});

export class PowerCalculationModel extends BaseClass {
  protected canRead(doc: PowerCalculationInterface): boolean {
    const { datasource, experiment } = this.getForeignRefs(doc);
    if (
      experiment &&
      !this.context.permissions.canReadSingleProjectResource(experiment.project)
    ) {
      return false;
    }
    if (datasource) {
      return this.context.permissions.canReadMultiProjectResource(
        datasource.projects || [],
      );
    }
    // Manual calculations have no datasource to inherit projects from.
    return this.context.permissions.canReadSingleProjectResource(doc.project);
  }
  // A linked calculation is part of its experiment's plan, so writing one
  // takes experiment edit rights on top of the query permission.
  protected canCreate(doc: PowerCalculationInterface): boolean {
    const { datasource, experiment } = this.getForeignRefs(doc);
    if (
      experiment &&
      !this.context.permissions.canUpdateExperiment(experiment, {})
    ) {
      return false;
    }
    return this.context.permissions.canRunPopulationDataQueries({
      projects: datasource
        ? datasource.projects || []
        : doc.project
          ? [doc.project]
          : [],
    });
  }
  protected canUpdate(existing: PowerCalculationInterface): boolean {
    return this.canCreate(existing);
  }
  protected canDelete(doc: PowerCalculationInterface): boolean {
    return this.canCreate(doc);
  }

  public async getByExperimentId(experimentId: string) {
    return this._findOne({ experimentId });
  }
}
