import Agenda from "agenda";
import { hasCurrentProcessResults } from "shared/enterprise";
import { getContextForAgendaJobByOrgId } from "back-end/src/services/organizations";
import { getExperimentsByIds } from "back-end/src/models/ExperimentModel";
import { computeAndStoreProcessResults } from "back-end/src/enterprise/services/experimentProcess";
import {
  UPDATE_PROCESS_SCORES,
  UpdateProcessScoresJob,
  queueProcessScoresJob,
} from "back-end/src/jobs/experimentQualityScoreQueue";

// Experiments judged per run; the rest continue in a follow-up job
const PAGE_SIZE = 25;

export default function (agenda: Agenda) {
  agenda.define(UPDATE_PROCESS_SCORES, async (job: UpdateProcessScoresJob) => {
    const { organization, experimentIds, force } = job.attrs.data ?? {};
    if (!organization || !experimentIds?.length) return;
    const context = await getContextForAgendaJobByOrgId(organization);
    const experiments = await getExperimentsByIds(
      context,
      experimentIds.slice(0, PAGE_SIZE),
    );
    await computeAndStoreProcessResults(
      context,
      force
        ? experiments
        : experiments.filter((e) => !hasCurrentProcessResults(e)),
    );
    if (experimentIds.length > PAGE_SIZE) {
      await queueProcessScoresJob({
        organization,
        experimentIds: experimentIds.slice(PAGE_SIZE),
        force,
      });
    }
  });
}
