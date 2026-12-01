import {
  getUserByEmail,
  lowercaseLegacyUserEmails,
} from "back-end/src/models/UserModel";
import { getCollection } from "back-end/src/util/mongo.util";

jest.mock("back-end/src/util/mongo.util", () => ({
  getCollection: jest.fn(),
  removeMongooseFields: jest.fn((doc) => doc),
}));

jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  IS_CLOUD: false,
}));

const mockSecrets = jest.requireMock<{ IS_CLOUD: boolean }>(
  "back-end/src/util/secrets",
);

function mockFindOne(results: unknown[]): jest.Mock {
  const findOne = jest.fn();
  results.forEach((r) => findOne.mockResolvedValueOnce(r));
  (getCollection as jest.Mock).mockReturnValue({ findOne });
  return findOne;
}

describe("getUserByEmail", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns the exact-case match without falling back", async () => {
    const exactDoc = { id: "u_1", email: "User@Example.com" };
    const findOne = mockFindOne([exactDoc]);

    const result = await getUserByEmail("User@Example.com");

    expect(result?.email).toBe("User@Example.com");
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith({
      email: { $eq: "User@Example.com" },
    });
  });

  it("retries with the lowercased email when the input had uppercase and exact missed", async () => {
    const lowerDoc = { id: "u_2", email: "user@example.com" };
    const findOne = mockFindOne([null, lowerDoc]);

    const result = await getUserByEmail("User@Example.com");

    expect(result?.email).toBe("user@example.com");
    expect(findOne).toHaveBeenCalledTimes(2);
    expect(findOne).toHaveBeenNthCalledWith(2, {
      email: { $eq: "user@example.com" },
    });
  });

  it("does not retry when the input is already lowercase", async () => {
    const findOne = mockFindOne([null]);

    const result = await getUserByEmail("user@example.com");

    expect(result).toBeNull();
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it("returns null when neither lookup matches", async () => {
    const findOne = mockFindOne([null, null]);

    const result = await getUserByEmail("Nobody@Example.com");

    expect(result).toBeNull();
    expect(findOne).toHaveBeenCalledTimes(2);
  });
});

describe("lowercaseLegacyUserEmails", () => {
  function mockUsers(
    legacyUsers: { id: string; email: string }[],
    lowercaseOwners: Record<string, string> = {},
  ) {
    const find = jest.fn(() => ({ toArray: async () => legacyUsers }));
    const findOne = jest.fn(async ({ email }: { email: { $eq: string } }) => {
      const id = lowercaseOwners[email.$eq];
      return id ? { id } : null;
    });
    const updateOne = jest.fn();
    (getCollection as jest.Mock).mockReturnValue({ find, findOne, updateOne });
    return { find, updateOne };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockSecrets.IS_CLOUD = false;
  });

  it("lowercases an email saved with capitals", async () => {
    const { updateOne } = mockUsers([{ id: "u_1", email: "User@Example.com" }]);

    await lowercaseLegacyUserEmails();

    expect(updateOne).toHaveBeenCalledWith(
      { id: "u_1" },
      { $set: { email: "user@example.com" } },
    );
  });

  it("leaves an email alone when another user already has it in lowercase", async () => {
    const { updateOne } = mockUsers(
      [{ id: "u_1", email: "User@Example.com" }],
      { "user@example.com": "u_2" },
    );

    await lowercaseLegacyUserEmails();

    expect(updateOne).not.toHaveBeenCalled();
  });

  it("keeps going when one update fails", async () => {
    const { updateOne } = mockUsers([
      { id: "u_1", email: "First@Example.com" },
      { id: "u_2", email: "Second@Example.com" },
    ]);
    updateOne.mockRejectedValueOnce(new Error("E11000 duplicate key"));

    await lowercaseLegacyUserEmails();

    expect(updateOne).toHaveBeenLastCalledWith(
      { id: "u_2" },
      { $set: { email: "second@example.com" } },
    );
  });

  it("does nothing on Cloud", async () => {
    mockSecrets.IS_CLOUD = true;
    const { find } = mockUsers([{ id: "u_1", email: "User@Example.com" }]);

    await lowercaseLegacyUserEmails();

    expect(find).not.toHaveBeenCalled();
  });
});
