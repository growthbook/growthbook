import mongoose from "mongoose";
import initMongo from "back-end/src/init/mongo";

const unsupported = new Error("Unsupported mechanism [ -301 ]");

describe("init/mongo", () => {
  let connect: jest.SpyInstance;
  const originalUrl = process.env.MONGO_URL;

  beforeEach(() => {
    connect = jest.spyOn(mongoose, "connect");
  });
  afterEach(() => {
    connect.mockRestore();
    if (originalUrl === undefined) delete process.env.MONGO_URL;
    else process.env.MONGO_URL = originalUrl;
  });

  it.each([
    "mongodb://u:p@h1:27017/growthbook",
    "mongodb://u:p@h1:27017/growthbook?authMechanism=DEFAULT",
    "mongodb://u:p@h1:27017/growthbook?authMechanism=default&w=1",
  ])("retries %s with SCRAM-SHA-1 when the server rejects it", async (url) => {
    process.env.MONGO_URL = url;
    connect.mockRejectedValueOnce(unsupported).mockResolvedValueOnce(mongoose);

    await initMongo();

    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenLastCalledWith(
      process.env.MONGO_URL,
      expect.objectContaining({ authMechanism: "SCRAM-SHA-1" }),
    );
  });

  it("retries with SCRAM-SHA-1 after migrating deprecated options", async () => {
    process.env.MONGO_URL =
      "mongodb://u:p@h1:27017/growthbook?useNewUrlParser=true";
    connect
      .mockRejectedValueOnce(new Error("unsupported options"))
      .mockRejectedValueOnce(unsupported)
      .mockResolvedValueOnce(mongoose);

    await initMongo();

    expect(connect).toHaveBeenLastCalledWith(
      "mongodb://u:p@h1:27017/growthbook",
      expect.objectContaining({ authMechanism: "SCRAM-SHA-1" }),
    );
  });

  it("keeps an explicit authMechanism", async () => {
    process.env.MONGO_URL =
      "mongodb://u:p@h1:27017/growthbook?authMechanism=SCRAM-SHA-256";
    connect.mockRejectedValue(unsupported);

    await expect(initMongo()).rejects.toThrow("MongoDB connection error.");

    for (const [, options] of connect.mock.calls) {
      expect(options).not.toHaveProperty("authMechanism");
    }
  });
});
