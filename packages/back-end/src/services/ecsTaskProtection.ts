import {
  DescribeServicesCommand,
  DescribeTasksCommand,
  ECSClient,
  UpdateTaskProtectionCommand,
} from "@aws-sdk/client-ecs";
import { stringToBoolean } from "shared/util";
import { logger } from "back-end/src/util/logger";
import { waitForActiveQueryRunners } from "back-end/src/queryRunners/QueryRunner";
import { getAgendaInstance } from "./queueing";

// Under the deploy pipeline's 30 minute wait for stability; it caps how long a deploy waits on this task.
const EXPIRES_IN_MINUTES = 20;
const RENEW_EVERY_MS = 5 * 60 * 1000;
const POLL_MS = 30 * 1000;

/**
 * Keeps ECS deployments from stopping this task mid-query. Once a newer
 * deployment is fully running, take no new work, let running jobs and queries
 * finish, then drop protection so ECS can stop the task.
 */
export async function startEcsTaskProtection(): Promise<void> {
  const metadataUri = process.env.ECS_CONTAINER_METADATA_URI_V4;
  if (!stringToBoolean(process.env.ECS_TASK_PROTECTION) || !metadataUri) {
    return;
  }

  const { Cluster: cluster, TaskARN: taskArn } = await (
    await fetch(`${metadataUri}/task`)
  ).json();
  const ecs = new ECSClient();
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
    return (
      !!primary &&
      primary.id !== deploymentId &&
      (primary.runningCount ?? 0) >= (primary.desiredCount ?? 1)
    );
  };

  let lastRenewed = 0;
  const timer = setInterval(async () => {
    try {
      if (await isSuperseded()) {
        clearInterval(timer);
        logger.info("Superseded by a newer deployment; finishing running work");
        await Promise.all([
          getAgendaInstance().drain(),
          waitForActiveQueryRunners(),
        ]);
        await setProtection(false);
        logger.info("Dropped ECS task protection");
      } else if (Date.now() - lastRenewed >= RENEW_EVERY_MS) {
        await setProtection(true);
        lastRenewed = Date.now();
      }
    } catch (e) {
      logger.warn(e, "ECS task protection check failed");
    }
  }, POLL_MS);
  timer.unref();
}
