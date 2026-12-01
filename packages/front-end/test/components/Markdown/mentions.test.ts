import {
  filterMentionCandidates,
  isMentionHref,
  memberMentionHint,
  mentionFromMatch,
  MENTION_TOKEN_IMPORT,
  MENTION_TOKEN_TYPED,
  mentionToken,
  mentionsToPlainText,
  parseMentionHref,
  teamMentionHint,
  type MentionCandidate,
} from "@/components/Markdown/mentions";

// Same pattern the back-end parses (back-end/src/notifications/mentions.ts).
const BACKEND_RE = /\[(@[^\]]*)\]\(mention:(user|team)\/([A-Za-z0-9_-]+)\)/g;

const candidates: MentionCandidate[] = [
  { type: "team", id: "team_data", name: "Data platform" },
  { type: "user", id: "u_dana", name: "Dana Analyst" },
  { type: "user", id: "u_bob", name: "Bob Builder" },
  { type: "user", id: "u_dave", name: "Dave Reviewer" },
  { type: "user", id: "u_sam", name: "Sam Adams" },
  { type: "user", id: "bad id!", name: "Dan Invalid" },
];

describe("mentionToken", () => {
  it("writes a token the back-end regex parses", () => {
    const token = mentionToken({ type: "user", id: "u_dave", name: "Dave" });
    expect(token).toBe("[@Dave](mention:user/u_dave)");
    const m = [...`hi ${token}`.matchAll(BACKEND_RE)];
    expect(m).toHaveLength(1);
    expect(m[0].slice(1)).toEqual(["@Dave", "user", "u_dave"]);
  });

  it("strips brackets that would break the token", () => {
    const token = mentionToken({ type: "team", id: "t_1", name: "Ops [EU]" });
    expect(token).toBe("[@Ops EU](mention:team/t_1)");
    expect([...token.matchAll(BACKEND_RE)][0][3]).toBe("t_1");
  });
});

describe("parseMentionHref", () => {
  it("parses user and team hrefs", () => {
    expect(parseMentionHref("mention:user/u_1")).toEqual({
      type: "user",
      id: "u_1",
    });
    expect(parseMentionHref("mention:team/team-2")).toEqual({
      type: "team",
      id: "team-2",
    });
  });

  it("rejects anything else", () => {
    expect(parseMentionHref("https://example.com")).toBeNull();
    expect(parseMentionHref("mention:org/o_1")).toBeNull();
    expect(parseMentionHref("mention:user/u 1")).toBeNull();
    expect(isMentionHref("mention:user/")).toBe(false);
    expect(isMentionHref("mention:user/u_1")).toBe(true);
  });
});

describe("mentionsToPlainText", () => {
  it("keeps the @Name and drops the link", () => {
    expect(
      mentionsToPlainText(
        "[@Bob](mention:user/u_bob) and [@Ops](mention:team/t_1), see [docs](https://x.y)",
      ),
    ).toBe("@Bob and @Ops, see [docs](https://x.y)");
  });
});

describe("filterMentionCandidates", () => {
  const names = (q: string, limit?: number) =>
    filterMentionCandidates(candidates, q, limit).map((c) => c.name);

  it("matches case-insensitively, members before teams", () => {
    expect(names("DA")).toEqual([
      "Dana Analyst",
      "Dave Reviewer",
      "Sam Adams",
      "Data platform",
    ]);
  });

  it("ranks name prefixes over word prefixes over substrings", () => {
    expect(names("a")).toEqual([
      "Dana Analyst",
      "Sam Adams",
      "Dave Reviewer",
      "Data platform",
    ]);
  });

  it("matches across a space in the query", () => {
    expect(names("dave r")).toEqual(["Dave Reviewer"]);
  });

  it("lists everyone for an empty query, up to the limit", () => {
    expect(names("", 2)).toEqual(["Dana Analyst", "Bob Builder"]);
  });

  it("drops ids the back-end can't parse", () => {
    expect(names("dan")).toEqual(["Dana Analyst"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(names("zzz")).toEqual([]);
  });
});

describe("mention token parsing", () => {
  it("reads a token back as the mention that wrote it", () => {
    const mention = { type: "team" as const, id: "t-1", name: "Ops EU" };
    const m = `cc ${mentionToken(mention)} please`.match(MENTION_TOKEN_IMPORT);
    expect(m?.index).toBe(3);
    expect(mentionFromMatch(m as RegExpMatchArray)).toEqual(mention);
  });

  it("only converts a typed token that ends the text", () => {
    expect(
      "[@Bob](mention:user/u_bob)".match(MENTION_TOKEN_TYPED),
    ).toBeTruthy();
    expect(
      "[@Bob](mention:user/u_bob) x".match(MENTION_TOKEN_TYPED),
    ).toBeNull();
  });

  it("ignores ordinary links", () => {
    expect("[@Bob](https://x.y)".match(MENTION_TOKEN_IMPORT)).toBeNull();
  });
});

describe("mention hints", () => {
  it("shows the part of an email before the domain", () => {
    expect(memberMentionHint("bob@example.com")).toBe("bob@");
    expect(memberMentionHint("no-at-sign")).toBe("no-at-sign");
  });

  it("counts a team's members", () => {
    expect(teamMentionHint(4)).toBe("Team · 4");
  });
});
