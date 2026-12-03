// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readHeaderHeight } from "@/components/Layout/headerHeight";

function setNarrow(narrow: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: narrow })),
  );
}

function addMenuToggle() {
  const toggle = document.createElement("button");
  toggle.id = "main-menu-toggle";
  document.body.appendChild(toggle);
}

afterEach(() => {
  document.documentElement.className = "";
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("readHeaderHeight", () => {
  it("is the old shell's height without the new shell's class", () => {
    setNarrow(true);
    addMenuToggle();
    expect(readHeaderHeight()).toBe(56);
  });

  it("is one row in the new shell at desktop width", () => {
    document.documentElement.classList.add("app-shell-new");
    setNarrow(false);
    addMenuToggle();
    expect(readHeaderHeight()).toBe(44);
  });

  it("is two rows in the new shell below the drawer breakpoint", () => {
    document.documentElement.classList.add("app-shell-new");
    setNarrow(true);
    addMenuToggle();
    expect(readHeaderHeight()).toBe(80);
  });

  it("stays one row on narrow pages without the sidebar", () => {
    document.documentElement.classList.add("app-shell-new");
    setNarrow(true);
    expect(readHeaderHeight()).toBe(44);
  });
});
