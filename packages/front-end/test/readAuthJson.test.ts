import { readAuthJson } from "@/services/readAuthJson";

describe("readAuthJson", () => {
  it("returns a JSON reply as is", async () => {
    const res = new Response(
      JSON.stringify({ status: 400, message: "Invalid email or password" }),
      { status: 400 },
    );
    expect(await readAuthJson(res)).toEqual({
      status: 400,
      message: "Invalid email or password",
    });
  });

  it("turns a proxy's non-JSON 429 into a wait message", async () => {
    const res = new Response("<html>Too Many Requests</html>", {
      status: 429,
    });
    expect(await readAuthJson(res)).toEqual({
      status: 429,
      message: "Too many requests. Wait a few minutes and try again.",
    });
  });

  it("turns other non-JSON replies into an error, even a 200", async () => {
    expect(
      await readAuthJson(new Response("Bad Gateway", { status: 502 })),
    ).toEqual({ status: 502, message: "An error occurred. Please try again." });
    expect(await readAuthJson(new Response("ok", { status: 200 }))).toEqual({
      status: 500,
      message: "An error occurred. Please try again.",
    });
  });
});
