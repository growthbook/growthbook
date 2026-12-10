// Packages no test exercises, stubbed to keep their init cost out of 300+ fresh
// module registries. The googleapis barrel alone eagerly requires 472 modules.
const STUBBED_DRIVERS = [
  "googleapis",
  "@sentry/node",
  "stripe",
  "openid-client",
  "jwks-rsa",
  "ai",
  "@ai-sdk/anthropic",
  "@ai-sdk/google",
  "@ai-sdk/mistral",
  "@ai-sdk/openai",
  "@ai-sdk/xai",
  "@dqbd/tiktoken",
  // Presto.test.ts imports the real one via "proxy-agent/dist/index".
  "proxy-agent",
  "kerberos",
  "@google-cloud/bigquery",
  "@google-cloud/storage",
  "@aws-sdk/client-athena",
  "@aws-sdk/client-sts",
  "@aws-sdk/client-s3",
  "@aws-sdk/client-cloudwatch",
  "@aws-sdk/credential-providers",
  "@aws-sdk/s3-request-presigner",
  "@aws-sdk/s3-presigned-post",
  "@databricks/sql",
  "@clickhouse/client",
  "mysql2",
  "mysql2/promise",
  "mssql",
];

const driverStubs = Object.fromEntries(
  STUBBED_DRIVERS.map((m) => [
    `^${m}$`,
    "<rootDir>/test/stubs/heavy-module.js",
  ]),
);

module.exports = {
  moduleFileExtensions: ["ts", "js", "node", "json"],
  transform: {
    "/node_modules/agenda/dist/.+\\.js$":
      "<rootDir>/test/transforms/stripImportAttributes.js",
    "^.+\\.(ts|tsx|js|mjs)$": "@swc/jest",
  },
  // uuid@14+ and agenda@6 ship ESM-only. Let swc transpile them for the Jest CJS runtime.
  transformIgnorePatterns: [
    "node_modules/(?!\\.pnpm/(uuid|agenda|@agendajs\\+mongo-backend)@|(uuid|agenda|@agendajs/mongo-backend)/)",
  ],
  testMatch: ["**/test/**/*.test.(ts|js)"],
  // Pinned rather than left in the OS temp dir so CI can cache it between runs.
  cacheDirectory: "<rootDir>/.jest-cache",
  moduleNameMapper: {
    ...driverStubs,
    "^axios$": "axios/dist/axios.js",
    "^@typespec/ts-http-runtime/internal/(.*)$":
      "<rootDir>/../../node_modules/.pnpm/@typespec+ts-http-runtime@0.3.1/node_modules/@typespec/ts-http-runtime/dist/commonjs/$1/internal.js",
  },
  setupFilesAfterEnv: ["<rootDir>/test/jest.setup.ts"],
  globalSetup: "<rootDir>/test/globalSetup.ts",
  globalTeardown: "<rootDir>/test/globalTeardown.ts",
  // For non-CI, lets make sure to cap the workers
  ...(process.env.CI ? {} : { maxWorkers: "50%" }),
  // Recycle workers before the heap fills; non-CI stays lower for cloud agents running a dev server alongside.
  workerIdleMemoryLimit: process.env.CI ? "2GB" : "1GB",
};
