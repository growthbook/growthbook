/** @jest-environment node */

it("does not access Node's localStorage when loading the SDK", async () => {
  const get = jest.fn();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get,
  });

  await import("../src");

  expect(get).not.toHaveBeenCalled();
});
