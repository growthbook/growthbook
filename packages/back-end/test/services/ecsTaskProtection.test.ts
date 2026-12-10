import http from "node:http";
import { AddressInfo } from "node:net";
import {
  DescribeServicesCommand,
  DescribeTasksCommand,
  ECSClient,
  UpdateTaskProtectionCommand,
} from "@aws-sdk/client-ecs";
import { startEcsTaskProtection } from "back-end/src/services/ecsTaskProtection";
import { getAgendaInstance } from "back-end/src/services/queueing";
import { logger } from "back-end/src/util/logger";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";

const OWN_DEPLOYMENT = "ecs-svc/111";
const TASK_ARN = "arn:aws:ecs:us-east-1:123456789012:task/prod-api-jobs/abc";

describe("startEcsTaskProtection", () => {
  // Stands in for the ECS task metadata endpoint
  let metadataServer: http.Server;
  let metadataUri: string;
  let primaryId: string;
  let failNextRelease: boolean;
  let failNextDescribeTasks: boolean;
  let send: jest.SpyInstance;

  beforeAll(async () => {
    await connectTestMongo();
    metadataServer = http.createServer((req, res) => {
      res.end(JSON.stringify({ Cluster: "prod-api-jobs", TaskARN: TASK_ARN }));
    });
    await new Promise<void>((resolve) => metadataServer.listen(0, resolve));
    const { port } = metadataServer.address() as AddressInfo;
    metadataUri = `http://127.0.0.1:${port}/v4/x`;
  });

  afterAll(async () => {
    await getAgendaInstance().stop();
    metadataServer.close();
    await disconnectTestMongo();
  });

  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ["nextTick", "setImmediate", "queueMicrotask"],
    });
    primaryId = OWN_DEPLOYMENT;
    failNextRelease = false;
    failNextDescribeTasks = false;
    send = jest
      .spyOn(ECSClient.prototype, "send")
      .mockImplementation(async (command: unknown) => {
        if (command instanceof DescribeTasksCommand) {
          if (failNextDescribeTasks) {
            failNextDescribeTasks = false;
            throw new Error("ThrottlingException");
          }
          return {
            tasks: [
              { startedBy: OWN_DEPLOYMENT, group: "service:prod-api-jobs" },
            ],
          };
        }
        if (command instanceof DescribeServicesCommand) {
          return {
            services: [{ deployments: [{ status: "PRIMARY", id: primaryId }] }],
          };
        }
        if (
          command instanceof UpdateTaskProtectionCommand &&
          !command.input.protectionEnabled &&
          failNextRelease
        ) {
          failNextRelease = false;
          throw new Error("ThrottlingException");
        }
        return {};
      });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const protectionCalls = () =>
    send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof UpdateTaskProtectionCommand)
      .map((command) => command.input.protectionEnabled);

  const start = () => startEcsTaskProtection({ enabled: true, metadataUri });
  const poll = () => jest.advanceTimersByTimeAsync(30 * 1000);

  it("protects the task at startup and renews it while its deployment is primary", async () => {
    await start();
    expect(protectionCalls()).toEqual([true]);

    await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(protectionCalls()).toEqual([true, true]);
  });

  it("retries a failed startup lookup", async () => {
    failNextDescribeTasks = true;
    const warn = jest.spyOn(logger, "warn");
    const started = start();
    while (!warn.mock.calls.length) await new Promise(setImmediate);
    expect(protectionCalls()).toEqual([]);

    await poll();
    await started;
    expect(protectionCalls()).toEqual([true]);
  });

  it("drops protection as soon as another deployment is primary, retrying a failed release", async () => {
    await start();
    primaryId = "ecs-svc/222";
    failNextRelease = true;

    // Start draining, try the release (fails), retry it
    await poll();
    await poll();
    await poll();
    expect(protectionCalls()).toEqual([true, false, false]);

    // Released: no more calls
    await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(protectionCalls()).toEqual([true, false, false]);
  });

  it("takes jobs again if ECS keeps the task after the handoff", async () => {
    const agendaStart = jest.spyOn(getAgendaInstance(), "start");
    await start();
    primaryId = "ecs-svc/222";
    await poll();
    await poll();
    expect(protectionCalls()).toEqual([true, false]);

    await jest.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(agendaStart).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60 * 1000);
    expect(agendaStart).toHaveBeenCalledTimes(1);

    // Its deployment primary again: protected, jobs not restarted twice
    primaryId = OWN_DEPLOYMENT;
    await poll();
    expect(protectionCalls()).toEqual([true, false, true]);
    expect(agendaStart).toHaveBeenCalledTimes(1);
  });

  it("keeps protection when its deployment becomes primary again", async () => {
    await start();
    primaryId = "ecs-svc/222";
    await poll();
    primaryId = OWN_DEPLOYMENT;
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(protectionCalls().filter((enabled) => !enabled)).toHaveLength(0);
    expect(protectionCalls().length).toBeGreaterThan(1);
  });
});
