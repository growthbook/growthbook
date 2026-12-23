import md5 from "md5";
import { entityTrackingKey } from "shared/util";
import { ReqContext } from "back-end/types/request";
import { ApiReqContext } from "back-end/types/api";
import { AppEvents } from "back-end/src/types/app-events";
import { trackEventForContext } from "back-end/src/services/growthbook";

export function trackExperimentImplementation(
  context: ReqContext | ApiReqContext,
  experiment: { id: string; status: string },
  type: AppEvents["Experiment Implementation Added"]["type"],
): void {
  trackEventForContext(context, "Experiment Implementation Added", {
    type,
    experiment_status: experiment.status,
    entity_id_hash: md5(entityTrackingKey(context.org.id, experiment.id)),
  });
}
