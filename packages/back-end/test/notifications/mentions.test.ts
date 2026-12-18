import {
  clipDetail,
  parseMentions,
  plainDetail,
  slackDetail,
} from "back-end/src/notifications/mentions";

const ana = "[@Ana](mention:user/u_ana)";
const team = "[@Platform](mention:team/team_p)";

describe("mention tokens", () => {
  it("parses users and teams once each", () => {
    expect(parseMentions(`${ana} ${team} ${ana}`)).toEqual([
      { type: "user", userId: "u_ana" },
      { type: "team", teamId: "team_p" },
    ]);
  });

  it("reads as plain text in-app and by email", () => {
    expect(plainDetail(`Hi ${ana}, ask ${team}`)).toBe(
      "Hi @Ana, ask @Platform",
    );
    expect(plainDetail(null)).toBe(null);
  });

  it("never cuts a token in half", () => {
    const text = `${"x".repeat(270)} ${ana}`;
    expect(clipDetail(text, 280)).toBe("x".repeat(270));
    expect(clipDetail("y".repeat(400), 280)).toHaveLength(280);
    expect(clipDetail(`a ${ana}`, 280)).toBe(`a ${ana}`);
  });

  it("renders linked users as Slack mentions and escapes the rest", () => {
    expect(
      slackDetail(
        `<b> ${ana} & ${team} [@Bo](mention:user/u_bo)`,
        new Map([["u_ana", "U123"]]),
      ),
    ).toBe("&lt;b&gt; <@U123> &amp; @Platform @Bo");
  });
});
