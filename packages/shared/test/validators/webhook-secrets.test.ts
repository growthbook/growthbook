import {
  referencedWebhookSecrets,
  webhookSecretAllowsOrigin,
} from "../../src/validators";

describe("referencedWebhookSecrets", () => {
  it("reads the key from every reference form and skips unclosed ones", () => {
    expect(
      referencedWebhookSecrets(
        "{{A}} {{ B }} {{[C D]}} {{ [ E ] }} {{{ F }}} {{}} {{ G",
      ),
    ).toEqual(["A", "B", "C D", "E", "F"]);
  });
});

describe("webhookSecretAllowsOrigin", () => {
  it("allows only the listed origins, and none when the list is empty", () => {
    const listed = { allowedOrigins: ["https://a.example"] };
    expect(webhookSecretAllowsOrigin(listed, "https://a.example")).toBe(true);
    expect(webhookSecretAllowsOrigin(listed, "https://b.example")).toBe(false);
    expect(
      webhookSecretAllowsOrigin({ allowedOrigins: [] }, "https://a.example"),
    ).toBe(false);
    expect(webhookSecretAllowsOrigin({}, "https://a.example")).toBe(false);
  });
});
