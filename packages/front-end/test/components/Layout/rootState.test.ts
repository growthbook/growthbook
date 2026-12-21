// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  hasRootClass,
  holdRootClass,
  ROOT_CLASS,
} from "@/components/Layout/rootState";

const name = ROOT_CLASS.motionOff;

afterEach(() => {
  document.documentElement.className = "";
});

describe("holdRootClass", () => {
  it("keeps the class on until the hold is released", () => {
    const release = holdRootClass(name);
    expect(hasRootClass(name)).toBe(true);
    release();
    expect(hasRootClass(name)).toBe(false);
  });

  it("keeps the class on while another hold is still out", () => {
    const first = holdRootClass(name);
    const second = holdRootClass(name);
    first();
    expect(hasRootClass(name)).toBe(true);
    second();
    expect(hasRootClass(name)).toBe(false);
  });

  it("counts a hold released twice once", () => {
    const first = holdRootClass(name);
    const second = holdRootClass(name);
    first();
    first();
    expect(hasRootClass(name)).toBe(true);
    second();
    expect(hasRootClass(name)).toBe(false);
  });
});
