jest.mock("back-end/src/util/secrets", () => ({
  ...jest.requireActual("back-end/src/util/secrets"),
  MINTLIFY_ASSISTANT_API_KEY: "mint_dsc_test",
}));
jest.mock("back-end/src/util/http.util", () => ({
  ...jest.requireActual("back-end/src/util/http.util"),
  fetch: jest.fn(),
}));

import { fetch } from "back-end/src/util/http.util";
import {
  DocsUnavailableError,
  mintlifySearch,
} from "back-end/src/services/docs/mintlify";

const mockFetch = fetch as jest.Mock;

describe("mintlify client", () => {
  beforeEach(() => mockFetch.mockReset());

  it("reports an unreachable provider as unavailable, not bad input", async () => {
    mockFetch.mockRejectedValue(new Error("The operation was aborted"));
    const err = await mintlifySearch("rules", 5).catch((e) => e);
    expect(err).toBeInstanceOf(DocsUnavailableError);
    expect(err.status).toBe(503);
  });

  it("reports provider errors as unavailable", async () => {
    mockFetch.mockResolvedValue({ status: 500, ok: false });
    await expect(mintlifySearch("rules", 5)).rejects.toBeInstanceOf(
      DocsUnavailableError,
    );
  });

  it("reports an unexpected response shape as unavailable", async () => {
    mockFetch.mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({ results: "not an array" }),
    });
    const err = await mintlifySearch("rules", 5).catch((e) => e);
    expect(err).toBeInstanceOf(DocsUnavailableError);
    expect(err.status).toBe(503);
  });

  it("treats a 404 as no results", async () => {
    mockFetch.mockResolvedValue({ status: 404, ok: false });
    await expect(mintlifySearch("rules", 5)).resolves.toEqual([]);
  });
});
