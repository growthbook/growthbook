import { pauseEventForwarder } from "back-end/src/services/eventForwarder/connector";

jest.mock("back-end/src/enterprise/licenseUtil", () => ({
  postEventForwarderStatusToLicenseServer: jest.fn(),
  postProvisionEventForwarderToLicenseServer: jest.fn(),
  postRestartEventForwarderToLicenseServer: jest.fn(),
  postResumeEventForwarderToLicenseServer: jest.fn(),
  postTeardownEventForwarderToLicenseServer: jest.fn(),
  postUpdateEventForwarderCredentialsToLicenseServer: jest.fn(),
}));

describe("pauseEventForwarder", () => {
  it("marks a ready forwarder paused", async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    const context = {
      org: { id: "org1" },
      throwPlanDoesNotAllowError: (message: string): never => {
        throw new Error(message);
      },
      models: {
        eventForwarderConfigs: {
          update,
        },
      },
    } as never;

    await pauseEventForwarder(context, {
      id: "ef_2",
      organization: "org1",
      datasourceId: "ds_2",
      sinkType: "bigquery",
      connectorName: "connector_2",
      status: "ready",
      topic: "topic_2",
      schemaId: 2,
      config: "{}",
      projects: [],
      dateCreated: new Date(),
      dateUpdated: new Date(),
    });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ef_2" }),
      expect.objectContaining({ status: "paused" }),
    );
    const licenseUtil = jest.requireMock<Record<string, jest.Mock>>(
      "back-end/src/enterprise/licenseUtil",
    );
    for (const fn of Object.values(licenseUtil)) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});
