(() => {
  // Mintlify runs custom scripts once per visit, and this document-level
  // listener keeps working across client-side navigations.
  if (location.hostname !== "docs.growthbook.io") return;

  // Undocumented Mintlify attribute. If this event stops, check it first.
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
        '[data-layout-item="content"] h2#give-this-guide-to-your-coding-agent',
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
