import {
  DecisionCriteriaInterface,
  decisionCriteriaInterface,
} from "shared/enterprise";
import { MakeModelClass } from "back-end/src/models/BaseModel";
import { getExperimentsUsingDecisionCriteria } from "back-end/src/models/ExperimentModel";

const BaseClass = MakeModelClass({
  schema: decisionCriteriaInterface,
  collectionName: "decisioncriteria",
  affectsDefinitionsVersion: true,
  idPrefix: "deccrit__",
  auditLog: {
    entity: "decisionCriteria",
    createEvent: "decisionCriteria.create",
    updateEvent: "decisionCriteria.update",
    deleteEvent: "decisionCriteria.delete",
  },
  globallyUniquePrimaryKeys: false,
});

// TODO: project scoping or make more permissive
export class DecisionCriteriaModel extends BaseClass {
  // CRUD permission checks
  protected canCreate(): boolean {
    return this.context.permissions.canCreateDecisionCriteria();
  }
  protected canRead(): boolean {
    return true;
  }
  protected canUpdate(): boolean {
    return this.context.permissions.canUpdateDecisionCriteria();
  }
  protected async beforeDelete(existing: DecisionCriteriaInterface) {
    const defaultDecisionCriteriaId =
      this.context.org.settings?.defaultDecisionCriteriaId;
    if (existing.id === defaultDecisionCriteriaId) {
      throw new Error("Cannot delete organization default decision criteria");
    }
    const experiments = await getExperimentsUsingDecisionCriteria(
      this.context,
      existing.id,
    );
    if (experiments.length > 0) {
      throw new Error(
        `Cannot delete decision criteria used by ${experiments.length} ${
          experiments.length === 1 ? "experiment" : "experiments"
        }. Update those experiments to use different decision criteria first.`,
      );
    }
  }
  protected canDelete(): boolean {
    return this.context.permissions.canDeleteDecisionCriteria();
  }
}
