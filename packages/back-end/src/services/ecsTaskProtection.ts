import {
  DescribeServicesCommand,
  DescribeTasksCommand,
  ECSClient,
  UpdateTaskProtectionCommand,
} from "@aws-sdk/client-ecs";
import { z } from "zod";
import { logger } from "back-end/src/util/logger";
import { fetch } from "back-end/src/util/http.util";
import {
  CRON_ENABLED,
  ECS_CONTAINER_METADATA_URI_V4,
  ECS_TASK_PROTECTION,
} from "back-end/src/util/secrets";
import { waitForActiveQueryRunners } from "back-end/src/queryRunners/QueryRunner";
import { getAgendaInstance } from "./queueing";

// Under the deploy pipeline's 30 minute wait for stability; it caps how long a deploy waits on this task.
const EXPIRES_IN_MINUTES = 20;
const RENEW_EVERY_MS = 5 * 60 * 1000;
const POLL_MS = 30 * 1000;
const RESUME_JOBS_AFTER_MS = 5 * 60 * 1000;

const taskMetadataValidator = z.object({
  Cluster: z.string().min(1),
  TaskARN: z.string().min(1),
});

async function describeTask(metadataUri: string) {
  const metadata: unknown = await (await fetch(`${metadataUri}/task`)).json();
  const { Cluster: cluster, TaskARN: taskArn } =
    taskMetadataValidator.parse(metadata);
  const ecs = new ECSClient({ region: taskArn.split(":")[3] });
  const { tasks } = await ecs.send(
    new DescribeTasksCommand({ cluster, tasks: [taskArn] }),
  );
  const deploymentId = tasks?.[0]?.startedBy;
  const service = tasks?.[0]?.group?.replace(/^service:/, "");
  return { ecs, cluster, taskArn, deploymentId, service };
}

/**
 * Keeps ECS deployments from stopping this task mid-query. Once another
 * deployment is primary, take no new jobs, let running jobs and queries
 * finish, then drop protection so ECS can stop the task. If ECS keeps it
 * anyway, take jobs again.
 */
export async function startEcsTaskProtection({
  enabled = ECS_TASK_PROTECTION,
  metadataUri = ECS_CONTAINER_METADATA_URI_V4,
} = {}): Promise<void> {
  if (!enabled || !metadataUri) return;

  let task: Awaited<ReturnType<typeof describeTask>>;
  for (;;) {
    try {
      task = await describeTask(metadataUri);
      break;
    } catch (e) {
      logger.warn(e, "Failed to look up this ECS task; retrying");
      await new Promise((resolve) => setTimeout(resolve, POLL_MS).unref());
    }
  }
  const { ecs, cluster, taskArn, deploymentId, service } = task;
  if (!deploymentId || !service) {
    logger.warn("ECS task protection needs a task started by a service");
    return;
  }

  const setProtection = (protectionEnabled: boolean) =>
    ecs.send(
      new UpdateTaskProtectionCommand({
        cluster,
        tasks: [taskArn],
        protectionEnabled,
        expiresInMinutes: protectionEnabled ? EXPIRES_IN_MINUTES : undefined,
      }),
    );

  const isSuperseded = async () => {
    const { services } = await ecs.send(
      new DescribeServicesCommand({ cluster, services: [service] }),
    );
    const primary = services?.[0]?.deployments?.find(
      (d) => d.status === "PRIMARY",
    );
    return !!primary && primary.id !== deploymentId;
  };

  let renewedAt = 0;
  let handoff: {
    done: boolean;
    releasedAt?: number;
    jobsResumed?: boolean;
  } | null = null;

  const resumeJobs = async () => {
    if (CRON_ENABLED) await getAgendaInstance().start();
  };

  const tick = async () => {
    if (await isSuperseded()) {
      if (!handoff) {
        logger.info("Superseded by another deployment; finishing running work");
        const current = { done: false };
        handoff = current;
        Promise.all([getAgendaInstance().drain(), waitForActiveQueryRunners()])
          .then(() => (current.done = true))
          .catch((e) => logger.warn(e, "Failed to finish running work"));
      }
      if (!handoff.done) return;
      if (handoff.releasedAt === undefined) {
        await setProtection(false);
        handoff.releasedAt = Date.now();
        renewedAt = 0;
        logger.info("Dropped ECS task protection");
      } else if (
        !handoff.jobsResumed &&
        Date.now() - handoff.releasedAt >= RESUME_JOBS_AFTER_MS
      ) {
        // ECS keeps old tasks while new ones fail to start; don't leave jobs stopped
        logger.info("ECS kept this task after the handoff; taking jobs again");
        handoff.jobsResumed = true;
        await resumeJobs();
      }
      return;
    }
    if (handoff) {
      logger.info("This task's deployment is primary again; taking jobs");
      const resumed = handoff.jobsResumed;
      handoff = null;
      if (!resumed) await resumeJobs();
    }
    if (Date.now() - renewedAt >= RENEW_EVERY_MS) {
      await setProtection(true);
      renewedAt = Date.now();
    }
  };

  const poll = async () => {
    try {
      await tick();
    } catch (e) {
      logger.warn(e, "ECS task protection check failed");
    }
    setTimeout(poll, POLL_MS).unref();
  };
  await poll();
}
