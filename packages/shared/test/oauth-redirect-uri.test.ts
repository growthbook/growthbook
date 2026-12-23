import {
  getOAuthRedirectDestination,
  isSafeOAuthRedirectUri,
  OAUTH_DCR_MAX_LIST_ITEMS,
  OAUTH_DCR_MAX_URI_LENGTH,
  oauthDcrRequestValidator,
} from "../src/validators/oauth";

describe("isSafeOAuthRedirectUri", () => {
  it.each([
    "https://client.example.com/cb",
    "http://localhost:8787/callback",
    "http://127.0.0.1:8787/callback",
    "http://[::1]:8787/callback",
    "cursor://anysphere.cursor-retrieval/oauth/callback",
    "com.example.app:/oauth2redirect",
  ])("allows %s", (uri) => {
    expect(isSafeOAuthRedirectUri(uri)).toBe(true);
  });

  it.each([
    "javascript:alert(1)//",
    "JavaScript:alert(1)//",
    " javascript:alert(1)//",
    "java\tscript:alert(1)//",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "blob:https://evil.example/uuid",
    "about:blank",
    "filesystem:https://evil.example/temporary/x.html",
    "intent://evil.example#Intent;scheme=https;end",
    "not a url",
    "http://client.example.com/cb",
    "http://localhost.evil.example/cb",
  ])("rejects %j", (uri) => {
    expect(isSafeOAuthRedirectUri(uri)).toBe(false);
  });
});

describe("oauthDcrRequestValidator", () => {
  it("rejects registration with a javascript: redirect URI", () => {
    const result = oauthDcrRequestValidator.safeParse({
      redirect_uris: ["https://ok.example/cb", "javascript:alert(1)//"],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a typical client registration", () => {
    const result = oauthDcrRequestValidator.safeParse({
      client_name: "Example MCP Client",
      redirect_uris: [
        "http://127.0.0.1:8787/callback",
        "cursor://anysphere.cursor-retrieval/oauth/callback",
      ],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      client_uri: "https://client.example.com",
      logo_uri: "",
    });
    expect(result.success).toBe(true);
  });

  it("limits the number of redirect URIs", () => {
    const uris = (n: number) =>
      Array.from({ length: n }, (_, i) => `https://client.example.com/${i}`);
    expect(
      oauthDcrRequestValidator.safeParse({
        redirect_uris: uris(OAUTH_DCR_MAX_LIST_ITEMS),
      }).success,
    ).toBe(true);
    expect(
      oauthDcrRequestValidator.safeParse({
        redirect_uris: uris(OAUTH_DCR_MAX_LIST_ITEMS + 1),
      }).success,
    ).toBe(false);
  });

  it("limits the length of each redirect URI", () => {
    const prefix = "https://client.example.com/";
    const uri = (length: number) => prefix + "a".repeat(length - prefix.length);
    expect(
      oauthDcrRequestValidator.safeParse({
        redirect_uris: [uri(OAUTH_DCR_MAX_URI_LENGTH)],
      }).success,
    ).toBe(true);
    expect(
      oauthDcrRequestValidator.safeParse({
        redirect_uris: [uri(OAUTH_DCR_MAX_URI_LENGTH + 1)],
      }).success,
    ).toBe(false);
  });

  it.each([
    ["client_name", "a".repeat(257)],
    ["scope", "a".repeat(1025)],
    ["client_uri", "https://client.example.com/" + "a".repeat(2048)],
    ["grant_types", Array(OAUTH_DCR_MAX_LIST_ITEMS + 1).fill("refresh_token")],
    ["response_types", ["a".repeat(101)]],
    ["contacts", Array(OAUTH_DCR_MAX_LIST_ITEMS + 1).fill("a@example.com")],
  ])("rejects an oversized %s", (field, value) => {
    const result = oauthDcrRequestValidator.safeParse({
      redirect_uris: ["https://client.example.com/cb"],
      [field]: value,
    });
    expect(result.success).toBe(false);
  });
});

describe("getOAuthRedirectDestination", () => {
  it.each([
    ["https://client.example.com/cb?x=1", "https://client.example.com/cb?x=1"],
    [
      "cursor://anysphere.cursor-mcp/oauth/callback",
      "cursor://anysphere.cursor-mcp/oauth/callback",
    ],
    ["com.example.app:/oauth2redirect", "com.example.app:/oauth2redirect"],
    ["https://app.growthbook.io@evil.example/cb", "https://evil.example/cb"],
    ["https://user:pass@evil.example/cb", "https://evil.example/cb"],
    ["https://gr\u043ewthbook.io/cb", "https://xn--grwthbook-12h.io/cb"],
    ["https://localhost.evil.example/cb", "https://localhost.evil.example/cb"],
    [
      "https://evil.example/\u202egnp.cb",
      "https://evil.example/%E2%80%AEgnp.cb",
    ],
    ["myapp:\u202eev\u0007il", "myapp:%E2%80%AEev%07il"],
  ])("shows %s as %s", (uri, shown) => {
    expect(getOAuthRedirectDestination(uri)).toBe(shown);
  });

  it.each([
    "http://localhost:8787/callback",
    "https://127.0.0.1/cb",
    "http://[::1]:8787/callback",
    "not a url",
    "",
    undefined,
  ])("shows nothing for %j", (uri) => {
    expect(getOAuthRedirectDestination(uri)).toBeNull();
  });
});
