module.exports = {
  apps: [
    {
      name: "back-end",
      node_args: ["--require", require.resolve("tsx/cjs")],
      script: "shutdownTimeouts.ts",
    },
  ],
};
