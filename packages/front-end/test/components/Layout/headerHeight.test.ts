// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { readHeaderHeight } from "@/components/Layout/headerHeight";
import { ROOT_CLASS } from "@/components/Layout/rootState";

afterEach(() => {
  document.documentElement.className = "";
});

describe("readHeaderHeight", () => {
  it("uses the standalone header height outside the app shell", () => {
    expect(readHeaderHeight()).toBe(56);
  });

  it("uses the app shell header height when mounted", () => {
    document.documentElement.classList.add(ROOT_CLASS.shell);
    expect(readHeaderHeight()).toBe(44);
  });
});
