import { referencedWebhookSecrets } from "../../src/validators";

describe("referencedWebhookSecrets", () => {
  it("reads the key from every reference form and skips unclosed ones", () => {
    expect(
      referencedWebhookSecrets(
        "{{A}} {{ B }} {{[C D]}} {{ [ E ] }} {{{ F }}} {{}} {{ G",
      ),
    ).toEqual(["A", "B", "C D", "E", "F"]);
  });
});
