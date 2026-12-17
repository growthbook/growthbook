import { shortName } from "@/components/Home/owner";

describe("shortName", () => {
  it("keeps the first name and the last initial", () => {
    expect(shortName("Priya Shah")).toBe("Priya S.");
    expect(shortName("Ana María López")).toBe("Ana L.");
  });

  it("leaves a single word or an email alone", () => {
    expect(shortName("Cher")).toBe("Cher");
    expect(shortName("priya@example.com")).toBe("priya@example.com");
  });
});
