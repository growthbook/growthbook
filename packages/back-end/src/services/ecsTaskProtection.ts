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

const taskMetadataValidator = z.object({
  Cluster: z.string().min(1),
  TaskARN: z.string().min(1),
});

/**
 * Keeps ECS deployments from stopping this task mid-query. Once another
 * deployment is primary, take no new jobs, let running jobs and queries
 * finish, then drop protection so ECS can stop the task.
 */
export async function startEcsTaskProtection({
  enabled = ECS_TASK_PROTECTION,
  metadataUri = ECS_CONTAINER_METADATA_URI_V4,
} = {}): Promise<void> {
  if (!enabled || !metadataUri) return;

  const metadata: unknown = await (await fetch(`${metadataUri}/task`)).json();
  const { Cluster: cluster, TaskARN: taskArn } =
    taskMetadataValidator.parse(metadata);
  const ecs = new ECSClient({ region: taskArn.split(":")[3] });
  const { tasks } = await ecs.send(
    new DescribeTasksCommand({ cluster, tasks: [taskArn] }),
  );
  const deploymentId = tasks?.[0]?.startedBy;
  const service = tasks?.[0]?.group?.replace(/^service:/, "");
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
  let handoff: { done: boolean } | null = null;

  // Returns whether to keep polling
  const tick = async (): Promise<boolean> => {
    if (await isSuperseded()) {
      if (!handoff) {
        logger.info("Superseded by another deployment; finishing running work");
        const current = { done: false };
        handoff = current;
        Promise.all([getAgendaInstance().drain(), waitForActiveQueryRunners()])
          .then(() => (current.done = true))
          .catch((e) => logger.warn(e, "Failed to finish running work"));
      }
      if (!handoff.done) return true;
      await setProtection(false);
      logger.info("Dropped ECS task protection");
      return false;
    }
    if (handoff) {
      logger.info("This task's deployment is primary again; taking jobs");
      handoff = null;
      if (CRON_ENABLED) await getAgendaInstance().start();
    }
    if (Date.now() - renewedAt >= RENEW_EVERY_MS) {
      await setProtection(true);
      renewedAt = Date.now();
    }
    return true;
  };

  const poll = async () => {
    let keepPolling = true;
    try {
      keepPolling = await tick();
    } catch (e) {
      logger.warn(e, "ECS task protection check failed");
    }
    if (keepPolling) setTimeout(poll, POLL_MS).unref();
  };
  await poll();
}
