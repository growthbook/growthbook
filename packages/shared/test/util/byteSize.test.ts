import { formatByteSizeString } from "../../src/util";

describe("formatByteSizeString", () => {
  it("gives a negative size the same unit as the matching positive one", () => {
    expect(formatByteSizeString(1536)).toBe("1.5 KB");
    expect(formatByteSizeString(-1536)).toBe("-1.5 KB");
  });

  it("keeps bytes for sizes under one byte", () => {
    expect(formatByteSizeString(0.5)).toBe("0.5 Bytes");
    expect(formatByteSizeString(-0.5)).toBe("-0.5 Bytes");
  });

  it("keeps a unit for the open end of a one-sided interval", () => {
    expect(formatByteSizeString(-Infinity)).toBe("-∞ YB");
    expect(formatByteSizeString(Infinity)).toBe("∞ YB");
  });
});
