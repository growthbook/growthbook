import type { ReqContext } from "back-end/types/request";

describe("getSlackNotificationsAuthorizeUrl", () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it("asks Slack for the notifications app's scopes only", async () => {
    process.env = {
      ...env,
      APP_ORIGIN: "http://localhost:3017",
      SLACK_NOTIFICATIONS_CLIENT_ID: "111.222",
      SLACK_NOTIFICATIONS_CLIENT_SECRET: "shh",
    };
    let authorizeUrl = "";
    await jest.isolateModulesAsync(async () => {
      const { getSlackNotificationsAuthorizeUrl } = await import(
        "back-end/src/services/slackNotificationsApp"
      );
      authorizeUrl = getSlackNotificationsAuthorizeUrl({
        org: { id: "org_1" },
        userId: "u_1",
      } as unknown as ReqContext);
    });
    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe(
      "https://slack.com/oauth/v2/authorize",
    );
    expect(url.searchParams.get("client_id")).toBe("111.222");
    expect(url.searchParams.get("scope")).toBe(
      "chat:write,im:write,users:read.email",
    );
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3017/integrations/slack/notifications",
    );
    expect(url.searchParams.get("state")).toBeTruthy();
  });
});
