// Fake Date only, so cache staleness follows explicit clock moves rather than how
// long SDK calls happen to take on a loaded machine.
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
