import { PowerCalculationInterface } from "shared/types/power-calculation";
import { UpdateProps } from "shared/types/base-model";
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
  protected canUpdate(
    existing: PowerCalculationInterface,
    updates: UpdateProps<PowerCalculationInterface>,
    newDoc: PowerCalculationInterface,
  ): boolean {
    // Attach and detach only record what was written to the experiment
    if (Object.keys(updates).every((key) => key === "attachedTargetMDEs")) {
      const { experiment } = this.getForeignRefs(existing);
      return (
        !!experiment &&
        this.context.permissions.canUpdateExperiment(experiment, {})
      );
    }
    return this.canCreate(existing) && this.canCreate(newDoc);
  }
  protected canDelete(doc: PowerCalculationInterface): boolean {
    return this.canCreate(doc);
  }

  public async getByExperimentId(experimentId: string) {
    return this._findOne({ experimentId });
  }
}
