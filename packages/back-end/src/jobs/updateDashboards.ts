import Agenda, { Job } from "agenda";
import type { DashboardInterface } from "shared/enterprise";
import {
  getContextForAgendaJobByOrgId,
  getContextForUserIdInOrg,
} from "back-end/src/services/organizations";
import type { ApiReqContext } from "back-end/types/api";
import { getUserById } from "back-end/src/models/UserModel";
import { logger } from "back-end/src/util/logger";
import { DashboardModel } from "back-end/src/enterprise/models/DashboardModel";
import { updateNonExperimentDashboard } from "back-end/src/enterprise/services/dashboards";
import { refreshDashboardDraft } from "back-end/src/enterprise/services/dashboardVersions";

const QUEUE_DASHBOARD_UPDATES = "queueDashboardUpdates";

const UPDATE_SINGLE_DASH = "updateSingleDashboard";
type UpdateSingleDashJob = Job<{
  organization: string;
  dashboardId: string;
}>;

export default async function (agenda: Agenda) {
  agenda.define(QUEUE_DASHBOARD_UPDATES, async () => {
    const dashboards = await DashboardModel.getDashboardsToUpdate();
    for (const { organization, id } of dashboards) {
      await queueDashboardUpdate(organization, id);
    }
  });

  agenda.define(UPDATE_SINGLE_DASH, updateSingleDashboard);

  await startUpdateJob();

  async function startUpdateJob() {
    const updateResultsJob = agenda.create(QUEUE_DASHBOARD_UPDATES, {});
    updateResultsJob.unique({});
    updateResultsJob.repeatEvery("10 minutes");
    await updateResultsJob.save();
  }

  async function queueDashboardUpdate(
    organization: string,
    dashboardId: string,
  ) {
    const job = agenda.create(UPDATE_SINGLE_DASH, {
      organization,
      dashboardId,
    }) as UpdateSingleDashJob;

    job.unique({
      dashboardId,
      organization,
    });
    job.schedule(new Date());
    await job.save();
  }
}

const updateSingleDashboard = async (job: UpdateSingleDashJob) => {
  const dashboardId = job.attrs.data?.dashboardId;
  const orgId = job.attrs.data?.organization;

  if (!dashboardId || !orgId) return;

  const context = await getContextForAgendaJobByOrgId(orgId);
  await refreshDashboardOnSchedule(context, dashboardId);
};

// Who a scheduled refresh runs as, or null when nobody can open the dashboard.
// A private dashboard runs as its owner, so its queries run only with the
// access the owner holds now. One with no owner was made with an API key and
// runs as the job, like a shared dashboard.
async function getRefreshContext(
  jobContext: ApiReqContext,
  dashboard: DashboardInterface,
): Promise<ApiReqContext | null> {
  if (dashboard.shareLevel !== "private" || !dashboard.userId) {
    return jobContext;
  }
  const dashboardId = dashboard.id;

  const ownerContext = await getContextForUserIdInOrg(
    jobContext.org,
    dashboard.userId,
  );
  if (!ownerContext) {
    const owner = await getUserById(dashboard.userId);
    logger.info(
      { dashboardId },
      owner?.suspended
        ? "Turning off auto-updates for a private dashboard whose owner is suspended"
        : "Turning off auto-updates for a private dashboard whose owner is no longer a member",
    );
    return null;
  }
  if (!(await ownerContext.models.dashboards.getById(dashboardId))) {
    logger.info(
      { dashboardId },
      "Turning off auto-updates for a private dashboard whose owner can no longer read it",
    );
    return null;
  }
  return ownerContext;
}

export async function refreshDashboardOnSchedule(
  jobContext: ApiReqContext,
  dashboardId: string,
) {
  const dashboard =
    await jobContext.models.dashboards.dangerousGetByIdForRefresh(dashboardId);
  if (!dashboard) return;

  const turnOffAutoUpdates = () =>
    jobContext.models.dashboards.dangerousUpdateBypassPermission(dashboard, {
      enableAutoUpdates: false,
    });

  let context: ApiReqContext | null;
  try {
    context = await getRefreshContext(jobContext, dashboard);
  } catch (e) {
    // Not the dashboard's fault, so it stays due and the next pass retries.
    logger.error(e, "Failed to load the owner of dashboard: " + dashboardId);
    return;
  }
  if (!context) {
    await turnOffAutoUpdates();
    return;
  }

  try {
    logger.info("Start Refreshing Results for dashboard " + dashboardId);
    await updateNonExperimentDashboard(context, dashboard);
    logger.info("Successfully Refreshed Results for dashboard " + dashboardId);
    // Publishing copies the draft's blocks live, so they get the new results too.
    const draft = await context.models.dashboardVersions.getDraft(dashboardId);
    if (draft) {
      await refreshDashboardDraft(context, dashboard, draft).catch((e) =>
        logger.error(e, "Failed to refresh dashboard draft: " + dashboardId),
      );
    }
  } catch (e) {
    logger.error(e, "Failed to update dashboard: " + dashboardId);
    // If we failed to update the dashboard, turn off auto-updating for the future
    try {
      await turnOffAutoUpdates();
    } catch (e) {
      logger.error(e, "Failed to turn off dashboard updates: " + dashboardId);
    }
  }
}
