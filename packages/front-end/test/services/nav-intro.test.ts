import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountPredatesNewNav,
  hasSeenNavIntro,
  isNavIntroDue,
  markNavIntroSeen,
  NAV_INTRO_KEY,
} from "@/services/nav-intro";

function blockStorage() {
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nav intro seen mark", () => {
  it("is unseen in a browser without the mark", () => {
    expect(hasSeenNavIntro()).toBe(false);
  });

  it("stays seen after it opens once", () => {
    markNavIntroSeen();
    expect(hasSeenNavIntro()).toBe(true);
  });

  it("counts a mark set by a test script as seen", () => {
    localStorage.setItem(NAV_INTRO_KEY, "1");
    expect(hasSeenNavIntro()).toBe(true);
  });

  it("counts a browser that blocks storage as having seen it", () => {
    blockStorage();
    expect(hasSeenNavIntro()).toBe(true);
    expect(isNavIntroDue("2025-01-01T00:00:00.000Z")).toBe(false);
  });

  it("opens without an error in a browser that blocks storage", () => {
    blockStorage();
    expect(() => markNavIntroSeen()).not.toThrow();
  });
});

describe("isNavIntroDue", () => {
  it("is due for an old account in a browser without the mark", () => {
    expect(isNavIntroDue("2025-01-01T00:00:00.000Z")).toBe(true);
  });

  it("is not due once it has opened", () => {
    markNavIntroSeen();
    expect(isNavIntroDue("2025-01-01T00:00:00.000Z")).toBe(false);
  });

  it("is not due for an account created at or after the cutoff", () => {
    expect(isNavIntroDue("2026-11-19T00:00:00.000Z")).toBe(false);
    expect(isNavIntroDue("2027-01-01T00:00:00.000Z")).toBe(false);
  });
});

describe("navIntroClaimsThisLoad", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("claims the load while the intro is due", async () => {
    const navIntro = await import("@/services/nav-intro");
    expect(navIntro.navIntroClaimsThisLoad("2025-01-01T00:00:00.000Z")).toBe(
      true,
    );
  });

  it("still claims the load after the intro opens and is no longer due", async () => {
    const navIntro = await import("@/services/nav-intro");
    navIntro.markNavIntroSeen();
    expect(navIntro.isNavIntroDue("2025-01-01T00:00:00.000Z")).toBe(false);
    expect(navIntro.navIntroClaimsThisLoad("2025-01-01T00:00:00.000Z")).toBe(
      true,
    );
  });

  it("does not claim a later load in a browser that has seen it", async () => {
    localStorage.setItem(NAV_INTRO_KEY, "1");
    const navIntro = await import("@/services/nav-intro");
    expect(navIntro.navIntroClaimsThisLoad("2025-01-01T00:00:00.000Z")).toBe(
      false,
    );
  });

  it("does not claim the load for an account that never saw the old navigation", async () => {
    const navIntro = await import("@/services/nav-intro");
    expect(navIntro.navIntroClaimsThisLoad("2027-01-01T00:00:00.000Z")).toBe(
      false,
    );
  });
});

describe("accountPredatesNewNav", () => {
  it("treats a missing date as an old account", () => {
    expect(accountPredatesNewNav(undefined)).toBe(true);
  });

  it("treats an unreadable date as an old account", () => {
    expect(accountPredatesNewNav("")).toBe(true);
    expect(accountPredatesNewNav("not a date")).toBe(true);
  });

  it("is true for an account created before the cutoff", () => {
    expect(accountPredatesNewNav("2026-11-18T23:59:59.999Z")).toBe(true);
  });

  it("is false for an account created exactly at the cutoff", () => {
    expect(accountPredatesNewNav("2026-11-19T00:00:00.000Z")).toBe(false);
  });

  it("is false for an account created after the cutoff", () => {
    expect(accountPredatesNewNav("2027-01-01T00:00:00.000Z")).toBe(false);
  });

  it("compares moments, not the text, across time zones", () => {
    // 2026-11-19T00:30Z, after the cutoff.
    expect(accountPredatesNewNav("2026-11-18T23:30:00.000-01:00")).toBe(false);
    // 2026-11-18T23:00Z, before the cutoff.
    expect(accountPredatesNewNav("2026-11-19T01:00:00.000+02:00")).toBe(true);
  });
});
