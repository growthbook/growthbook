// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readHeaderHeight } from "@/components/Layout/headerHeight";

afterEach(() => {
  document.documentElement.className = "";
});

describe("readHeaderHeight", () => {
  it("is the old shell's height without the new shell's class", () => {
    expect(readHeaderHeight()).toBe(56);
  });

  it("is one row in the new shell", () => {
    document.documentElement.classList.add("app-shell-new");
    expect(readHeaderHeight()).toBe(44);
  });
});
