import mongoose from "mongoose";
import {
  checkMongoVersion,
  getOutdatedMongoVersion,
} from "back-end/src/util/mongo.util";

describe("checkMongoVersion", () => {
  const originalDb = mongoose.connection.db;
  const command = jest.fn();
  beforeEach(() => {
    command.mockReset();
    mongoose.connection.db = { command } as unknown as typeof originalDb;
  });
  afterAll(() => {
    mongoose.connection.db = originalDb;
  });

  it("ignores MongoDB 4.4 and failed checks, and reports older servers", async () => {
    command.mockResolvedValueOnce({ maxWireVersion: 9 });
    await checkMongoVersion();
    expect(getOutdatedMongoVersion()).toBeNull();

    command.mockRejectedValueOnce(new Error("not authorized"));
    await checkMongoVersion();
    expect(getOutdatedMongoVersion()).toBeNull();

    command
      .mockResolvedValueOnce({ maxWireVersion: 8 })
      .mockResolvedValueOnce({ version: "4.2.24" });
    await checkMongoVersion();
    expect(getOutdatedMongoVersion()).toBe("4.2.24");
  });
});
