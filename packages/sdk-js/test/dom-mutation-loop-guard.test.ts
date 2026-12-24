import { GrowthBook } from "../src";
import {
  guardDOMMutationLoop,
  DOMMutationLoopInfo,
} from "../src/dom-mutation-loop-guard";
import { DOMMutation } from "../src/types/growthbook";

function sleep(ms = 20) {
  return new Promise((res) => setTimeout(res, ms));
}

const htmlMutation: DOMMutation = {
  selector: "#target",
  action: "set",
  attribute: "html",
  value: "changed",
};

function getTarget(): HTMLElement {
  return document.getElementById("target") as HTMLElement;
}

// Simulates a client-side framework that keeps replacing the target's content
function churn(times: number, target = getTarget()) {
  for (let i = 0; i < times; i++) {
    target.innerHTML = i % 2 ? "original" : "changed";
  }
}

describe("guardDOMMutationLoop", () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="target">original</div>';
  });

  it("does not revert mutations below the threshold", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
    });

    churn(3);
    await sleep();

    expect(reverts).toBe(0);
    stop();
  });

  it("reverts a mutation that keeps being re-applied", async () => {
    let reverts = 0;
    const detected: DOMMutationLoopInfo[] = [];
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
      onLoopDetected: (info) => detected.push(info),
    });

    churn(10);
    await sleep();

    expect(reverts).toBe(1);
    expect(detected).toHaveLength(1);
    expect(detected[0].selector).toEqual("#target");
    expect(detected[0].attribute).toEqual("html");
    expect(detected[0].changes).toBeGreaterThan(5);

    // Trips at most once, even if the page keeps changing
    churn(10);
    await sleep();

    expect(reverts).toBe(1);
    expect(detected).toHaveLength(1);
    stop();
  });

  it("resets the count after a quiet window", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
      windowMs: 50,
    });

    churn(3);
    await sleep(80);

    churn(3);
    await sleep();

    expect(reverts).toBe(0);

    churn(3);
    await sleep();

    expect(reverts).toBe(1);
    stop();
  });

  it("keeps watching elements that are replaced by the page", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
    });

    document.body.innerHTML = '<div id="target">original</div>';
    await sleep(40);

    churn(10);
    await sleep();

    expect(reverts).toBe(1);
    stop();
  });

  it("stops watching when the cleanup function is called", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
    });

    stop();
    churn(10);
    await sleep();

    expect(reverts).toBe(0);
  });

  it("protects elements that mount after the guard is created", async () => {
    document.body.innerHTML = "";

    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
    });

    // The target is rendered later, e.g. by a client-side router
    document.body.innerHTML = '<div id="target">original</div>';
    await sleep(40);

    churn(10);
    await sleep();

    expect(reverts).toBe(1);
    stop();
  });

  it("attributes descendant mutations to the matched element", async () => {
    document.body.innerHTML = '<div id="target"><span>original</span></div>';

    let reverts = 0;
    const stop = guardDOMMutationLoop(htmlMutation, () => reverts++, {
      maxChanges: 5,
    });

    // characterData records point at the text node, not at the matched element
    const text = document.querySelector("#target span")!.firstChild as Text;
    for (let i = 0; i < 10; i++) {
      text.data = i % 2 ? "original" : "changed";
    }
    await sleep();

    expect(reverts).toBe(1);
    stop();
  });

  it("does nothing for an invalid selector", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(
      { ...htmlMutation, selector: "#target[" },
      () => reverts++,
      { maxChanges: 5 },
    );

    churn(10);
    await sleep();

    expect(reverts).toBe(0);
    stop();
  });

  it("does nothing when the selector never matches anything", async () => {
    let reverts = 0;
    const stop = guardDOMMutationLoop(
      { ...htmlMutation, selector: "#missing" },
      () => reverts++,
      { maxChanges: 5 },
    );

    churn(10);
    await sleep();

    expect(reverts).toBe(0);
    stop();
  });

  it("does not revert a normal render across many matched elements", async () => {
    document.body.innerHTML = Array.from(
      { length: 30 },
      (_, i) => `<button class="item" data-state="off">${i}</button>`,
    ).join("");

    const items = Array.from(
      document.querySelectorAll(".item"),
    ) as HTMLElement[];
    let reverts = 0;
    const stop = guardDOMMutationLoop(
      {
        selector: ".item",
        action: "set",
        attribute: "data-state",
        value: "on",
      },
      () => reverts++,
      { maxChanges: 5 },
    );

    // One ordinary render that updates every matched element once
    items.forEach((item) => (item.dataset.state = "on"));
    await sleep();

    expect(reverts).toBe(0);
    stop();
  });

  it("reverts a single element that keeps churning among many matches", async () => {
    document.body.innerHTML = Array.from(
      { length: 30 },
      (_, i) => `<button class="item" data-state="off">${i}</button>`,
    ).join("");

    const items = Array.from(
      document.querySelectorAll(".item"),
    ) as HTMLElement[];
    let reverts = 0;
    const stop = guardDOMMutationLoop(
      {
        selector: ".item",
        action: "set",
        attribute: "data-state",
        value: "on",
      },
      () => reverts++,
      { maxChanges: 5 },
    );

    for (let i = 0; i < 10; i++) {
      items[7].dataset.state = i % 2 ? "off" : "on";
    }
    await sleep();

    expect(reverts).toBe(1);
    stop();
  });
});

describe("GrowthBook visual changes", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("breaks a mutation loop caused by a page that reverts the change", async () => {
    document.body.innerHTML = '<div id="target">original</div>';
    const target = getTarget();

    // A framework that restores its own HTML on every render
    let reverts = 0;
    const framework = new MutationObserver(() => {
      if (reverts >= 30) return;
      if (target.innerHTML !== "original") {
        reverts++;
        target.innerHTML = "original";
      }
    });
    framework.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });

    const logs: Array<{ msg: string; ctx: Record<string, unknown> }> = [];
    const gb = new GrowthBook({
      attributes: { id: "1" },
      url: "https://example.com",
      debug: true,
      log: (msg, ctx) => logs.push({ msg, ctx }),
      experiments: [
        {
          key: "loop-experiment",
          weights: [0, 1],
          variations: [
            {},
            {
              domMutations: [htmlMutation],
            },
          ],
          urlPatterns: [
            {
              type: "simple",
              include: true,
              pattern: "example.com",
            },
          ],
        },
      ],
    });

    await sleep(50);

    // The guard stopped the fight and reverted the change
    expect(reverts).toBeGreaterThan(0);
    expect(target.innerHTML).toEqual("original");
    expect(logs.some((l) => l.msg.includes("kept overwriting"))).toBe(true);

    framework.disconnect();
    gb.destroy();
  });
});
