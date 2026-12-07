(() => {
  // Mintlify can execute custom scripts again during client-side navigation.
  const installed = Symbol.for("growthbook.docs.agentPromptCopy");
  if (location.hostname !== "docs.growthbook.io" || document[installed]) return;
  document[installed] = true;

  const copySelector = 'button[data-testid="copy-code-button"]';
  document.addEventListener(
    "click",
    (event) => {
      const button = event.target.closest?.(copySelector);
      if (!button || typeof window.plausible !== "function") return;

      const guide = /^\/guides-for-agents\/([a-z0-9-]+)\/?$/.exec(
        location.pathname,
      );
      if (!guide) return;

      const heading = document.querySelector(
        "#content h2#give-this-guide-to-your-coding-agent",
      );
      // The handoff is the first code block in this section. The next section
      // may have a copy button of its own even if the handoff is missing.
      let block = heading?.nextElementSibling;
      while (block && !block.matches("h1, h2")) {
        const firstCopy = block.querySelector(copySelector);
        if (firstCopy) {
          if (firstCopy === button) {
            // The docs GTM container owns the Plausible loader and its queue.
            window.plausible("agent-prompt-copy", {
              props: { guide_slug: guide[1] },
            });
          }
          return;
        }
        block = block.nextElementSibling;
      }
    },
    true,
  );
})();
