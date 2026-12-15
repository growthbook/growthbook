import { greeting } from "@/components/Home/greeting";

describe("greeting", () => {
  it.each([
    [0, "Good morning, Ana"],
    [11, "Good morning, Ana"],
    [12, "Good afternoon, Ana"],
    [17, "Good afternoon, Ana"],
    [18, "Good evening, Ana"],
    [23, "Good evening, Ana"],
  ])("at hour %i says %s", (hour, expected) => {
    expect(greeting(hour, "Ana")).toBe(expected);
  });

  it("uses only the first name", () => {
    expect(greeting(9, "  Ana María López ")).toBe("Good morning, Ana");
  });

  it("drops the comma when there is no name", () => {
    expect(greeting(9, "")).toBe("Good morning");
    expect(greeting(20, "   ")).toBe("Good evening");
  });
});
