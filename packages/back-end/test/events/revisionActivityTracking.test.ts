import { createHash } from "crypto";
import { GrowthBookClient } from "@growthbook/growthbook";
import mongoose from "mongoose";
import {
  revisionActivityEventName,
  trackRevisionActivity,
} from "back-end/src/events/revisionActivityTracking";
import {
  connectTestMongo,
  disconnectTestMongo,
} from "back-end/test/test-helpers";
import { sdkConnectionFactory } from "back-end/test/factories/SdkConnection.factory";

jest
  .spyOn(GrowthBookClient.prototype, "init")
  .mockResolvedValue({ success: true, source: "init" });
const logged = jest
  .spyOn(GrowthBookClient.prototype, "logEvent")
  .mockImplementation(() => undefined);

const md5 = (value: string) => createHash("md5").update(value).digest("hex");

describe("revisionActivityEventName", () => {
  it.each([
    ["created", "Revision Created"],
    ["reviewRequested", "Revision Review Requested"],
    ["publishScheduleChanged", "Revision Publish Schedule Changed"],
  ])("names %s %s", (action, name) => {
    expect(revisionActivityEventName(action)).toBe(name);
  });
});

describe("trackRevisionActivity", () => {
  const context = {
    org: { id: "org_123" },
    auditUser: { type: "dashboard", id: "u_1" },
  } as unknown as Parameters<typeof trackRevisionActivity>[0];

  beforeEach(() => logged.mockClear());

  it("logs a revision event with its resource, action, actor and hashed ids", () => {
    trackRevisionActivity(context, "savedGroup", "revision.published", "sg_1", {
      object: { version: 3 },
    });
    expect(logged).toHaveBeenCalledWith(
      "Revision Published",
      {
        resource: "savedGroup",
        action: "published",
        actor: "dashboard",
        entity_id_hash: md5("org_123:sg_1"),
        revision_id_hash: md5("org_123:sg_1:3"),
        revision_version: 3,
      },
      expect.anything(),
    );
  });

  it("leaves out what the event doesn't carry", () => {
    trackRevisionActivity(context, "feature", "revision.created", "f1", {});
    expect(logged).toHaveBeenCalledWith(
      "Revision Created",
      {
        resource: "feature",
        action: "created",
        actor: "dashboard",
        entity_id_hash: md5("org_123:f1"),
      },
      expect.anything(),
    );
    logged.mockClear();
    trackRevisionActivity(context, "feature", "revision.created", null, {
      object: { version: 1 },
    });
    expect(logged).toHaveBeenCalledWith(
      "Revision Created",
      {
        resource: "feature",
        action: "created",
        actor: "dashboard",
      },
      expect.anything(),
    );
  });

  it("ignores events that aren't about a revision", () => {
    trackRevisionActivity(context, "feature", "updated", "f1", {});
    expect(logged).not.toHaveBeenCalled();
  });

  describe("sdk_connected on a published feature", () => {
    const connections = () => mongoose.connection.collection("sdkconnections");

    beforeAll(connectTestMongo);
    afterAll(disconnectTestMongo);
    beforeEach(() => connections().deleteMany({}));

    it.each([
      ["a connection that has been used", { connected: true }, true],
      ["a connection nothing has used", { connected: false }, false],
      ["an archived one", { connected: true, archived: true }, false],
      [
        "another org's connection",
        { connected: true, organization: "org_other" },
        false,
      ],
    ])("with %s", async (_, fields, sdkConnected) => {
      await connections().insertOne(
        sdkConnectionFactory.build({ organization: "org_123", ...fields }),
      );
      await trackRevisionActivity(
        context,
        "feature",
        "revision.published",
        "f1",
        { object: { version: 2 } },
      );
      expect(logged).toHaveBeenCalledWith(
        "Revision Published",
        expect.objectContaining({ sdk_connected: sdkConnected }),
        expect.anything(),
      );
    });
  });
});
