// Fake Date only, so cache staleness follows explicit clock moves rather than how
// long SDK calls happen to take on a loaded machine. doNotFake lists every Jest
// fakeable API except Date, so setTimeout and setInterval stay real. Callers
// restore with jest.useRealTimers() in afterEach.
export function useFrozenClock() {
  jest.useFakeTimers({
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });
}

export function advanceClock(ms: number) {
  jest.setSystemTime(Date.now() + ms);
}
