import {
  DescribeServicesCommand,
  DescribeTasksCommand,
  ECSClient,
  UpdateTaskProtectionCommand,
} from "@aws-sdk/client-ecs";
import { startEcsTaskProtection } from "back-end/src/services/ecsTaskProtection";

const OWN_DEPLOYMENT = "ecs-svc/111";

describe("startEcsTaskProtection", () => {
  let primary: { id: string; runningCount: number; desiredCount: number };
  let send: jest.SpyInstance;

  const protectionCalls = () =>
    send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof UpdateTaskProtectionCommand)
      .map((command) => command.input);

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] });
    process.env.ECS_TASK_PROTECTION = "true";
    process.env.ECS_CONTAINER_METADATA_URI_V4 = "http://169.254.170.2/v4/x";
    jest.spyOn(global, "fetch").mockResolvedValue({
      json: async () => ({ Cluster: "prod-api-jobs", TaskARN: "task/1" }),
    } as Response);
    primary = { id: OWN_DEPLOYMENT, runningCount: 8, desiredCount: 8 };
    send = jest
      .spyOn(ECSClient.prototype, "send")
      .mockImplementation(async (command: unknown) => {
        if (command instanceof DescribeTasksCommand) {
          return {
            tasks: [
              { startedBy: OWN_DEPLOYMENT, group: "service:prod-api-jobs" },
            ],
          };
        }
        if (command instanceof DescribeServicesCommand) {
          return {
            services: [{ deployments: [{ status: "PRIMARY", ...primary }] }],
          };
        }
        return {};
      });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const start = async () => {
    await startEcsTaskProtection();
    await jest.advanceTimersByTimeAsync(30 * 1000);
  };

  it("protects the task while its deployment is current", async () => {
    await start();
    expect(protectionCalls()).toEqual([
      expect.objectContaining({
        protectionEnabled: true,
        expiresInMinutes: 20,
      }),
    ]);
  });

  it("drops protection once a newer deployment is fully running", async () => {
    await start();
    primary = { id: "ecs-svc/222", runningCount: 8, desiredCount: 8 };
    await jest.advanceTimersByTimeAsync(30 * 1000);
    expect(protectionCalls().at(-1)).toEqual(
      expect.objectContaining({ protectionEnabled: false }),
    );
  });

  it("keeps protection while the newer deployment is still starting", async () => {
    await start();
    primary = { id: "ecs-svc/222", runningCount: 3, desiredCount: 8 };
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(protectionCalls().every((input) => input.protectionEnabled)).toBe(
      true,
    );
  });
});
