// swc 1.3 can't parse import attributes (agenda@6); drop them, since require() loads JSON without one.
const { createTransformer } = require("@swc/jest");

const swc = createTransformer();
const IMPORT_ATTRIBUTES = /\s+with\s*\{\s*type:\s*['"]json['"]\s*\}/g;

module.exports = {
  ...swc,
  process: (src, filename, options) =>
    swc.process(src.replace(IMPORT_ATTRIBUTES, ""), filename, options),
};
