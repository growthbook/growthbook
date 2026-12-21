import {
  renderedWebhookOrigin,
  secretsReplacer,
} from "back-end/src/util/secrets";

describe("secretsReplacer", () => {
  const apply = secretsReplacer({
    TOKEN: "t&1",
    "my-key": "hyphen",
    "API KV": "space",
  });

  it("substitutes every supported reference form", () => {
    expect(
      apply(
        "{{TOKEN}} {{ TOKEN }} {{[TOKEN]}} {{{ TOKEN }}} {{my-key}} {{ API KV }}",
      ),
    ).toBe("t&1 t&1 t&1 t&1 hyphen space");
    expect(apply("?t={{ TOKEN }}", { encode: encodeURIComponent })).toBe(
      "?t=t%261",
    );
    expect(apply({ "X-{{my-key}}": "Bearer {{TOKEN}}" })).toEqual({
      "X-hyphen": "Bearer t&1",
    });
  });

  it("throws on a reference that isn't a known secret", () => {
    expect(() => apply("{{ NOPE }}")).toThrow('"NOPE" not defined');
    expect(() => apply("{{ constructor }}")).toThrow();
  });

  it("runs no template syntax", () => {
    [
      "{{!-- comment --}}",
      "{{#if TOKEN}}a{{/if}}",
      '{{lookup this "TOKEN"}}',
      "{{log TOKEN}}",
    ].forEach((template) => expect(() => apply(template)).toThrow());
    expect(apply("{{{TOKEN}} {{TOKEN}}}")).toBe("{t&1 t&1}");
  });

  it("scans an unclosed reference in linear time", () => {
    const header = "{{" + " ".repeat(5000) + "x";
    const start = performance.now();
    expect(apply(header)).toBe(header);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("redacts a value as sent in a URL or as is", () => {
    const url = apply("https://x.example/?t={{TOKEN}}", {
      encode: encodeURIComponent,
    });
    expect(apply.redact(`request to ${url} failed`)).toBe(
      "request to https://x.example/?t={{TOKEN}} failed",
    );
    expect(apply.redact("invalid token t&1")).toBe("invalid token {{TOKEN}}");
  });

  it("redacts only the secrets it filled in, as node-fetch quotes them", () => {
    const fresh = secretsReplacer({ TOKEN: "ab'cd", REGION: "us" });
    fresh("?t={{TOKEN}}", { encode: encodeURIComponent });
    expect(
      fresh.redact('request to https://x.example/?t=ab%27cd failed: "status"'),
    ).toBe('request to https://x.example/?t={{TOKEN}} failed: "status"');
  });
});

describe("renderedWebhookOrigin", () => {
  it("can't be pointed away from the typed host by a template comment", () => {
    expect(
      renderedWebhookOrigin(
        "https://{{!--@allowed.host/--}}attacker.example/?s={{ SECRET }}",
        { SECRET: "s" },
      ),
    ).toBe(null);
  });

  it("resolves a secret in the host, encoded as the request encodes it", () => {
    expect(
      renderedWebhookOrigin("https://{{ HOST }}/hook", { HOST: "a.example" }),
    ).toBe("https://a.example");
    expect(
      renderedWebhookOrigin("https://ok.example/{{ S }}", { S: "@evil/" }),
    ).toBe("https://ok.example");
  });

  it("returns null when the URL can't be rendered", () => {
    expect(renderedWebhookOrigin("https://ok.example/{{ NOPE }}", {})).toBe(
      null,
    );
  });
});
