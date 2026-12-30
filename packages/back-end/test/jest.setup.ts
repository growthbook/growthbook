// Polyfill web streams for Node.js test environment
import { TransformStream } from "node:stream/web";
import { webcrypto } from "node:crypto";

global.TransformStream = TransformStream as typeof globalThis.TransformStream;

// uuid@14 expects `crypto` to be a global; Jest's VM context doesn't
// expose Node 20+'s built-in `globalThis.crypto` by default.
if (!globalThis.crypto) {
  globalThis.crypto = webcrypto as unknown as Crypto;
}

// SDK streams outlive individual clients and keep Jest workers alive.
jest.mock("@growthbook/growthbook", () => {
  const sdk = jest.requireActual<typeof import("@growthbook/growthbook")>(
    "@growthbook/growthbook",
  );
  sdk.configureCache({ backgroundSync: false });
  sdk.setPolyfills({
    fetch: async () => Response.json({ features: {} }),
  });
  return sdk;
});

jest.mock("@growthbook/growthbook/plugins", () => ({
  ...jest.requireActual<typeof import("@growthbook/growthbook/plugins")>(
    "@growthbook/growthbook/plugins",
  ),
  growthbookTrackingPlugin: () => () => undefined,
}));

// Mock snowflake-sdk to prevent open handles from CustomGC
jest.mock("snowflake-sdk", () => ({
  createConnection: jest.fn(),
  configure: jest.fn(),
}));

jest.mock("back-end/src/services/python", () => ({
  statsServerPool: {
    acquire: jest.fn(),
    release: jest.fn(),
  },
}));
