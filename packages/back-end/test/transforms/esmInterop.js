// Rewrites the ESM-only syntax Jest's CJS sandbox can't run; prod Node runs these files as shipped.
const { createTransformer } = require("@swc/jest");

const swc = createTransformer();
const REWRITES = [
  // agenda@6: swc 1.3 can't parse import attributes, and require() loads JSON without one.
  [/\s+with\s*\{\s*type:\s*['"]json['"]\s*\}/g, ""],
  // mongodb@7: import() needs --experimental-vm-modules in Jest; failing, the driver sends empty handshake metadata.
  [/\(await import\('os'\)\)/g, "require('os')"],
];

module.exports = {
  ...swc,
  process: (src, filename, options) =>
    swc.process(
      REWRITES.reduce((s, [pattern, to]) => s.replace(pattern, to), src),
      filename,
      options,
    ),
};
