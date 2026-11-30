import mutate, { DeclarativeMutation } from "dom-mutator";
import type {
  ApplyDomChangesCallback,
  AutoExperimentVariation,
  Plugin,
} from "../types/growthbook";
import { addAutoExperimentHandler } from "./utils/auto-experiments";

export type VisualEditorPluginOptions = {
  /**
   * Custom JavaScript runs with full access to the page. Without this, an
   * experiment where any variation has custom JavaScript doesn't run.
   */
  allowCustomJs?: boolean;
  jsInjectionNonce?: string;
  applyDomChangesCallback?: ApplyDomChangesCallback;
};

// Keeps a mutation off <script> and <base>, whose text or URL can be made to run JavaScript.
function withoutScripts(selector: string): string | null {
  const probe = document.createDocumentFragment();
  try {
    // Only a selector that doesn't parse alone can close the :is() early
    probe.querySelector(selector);
    const guarded = `:not(script, base):is(${selector})`;
    probe.querySelector(guarded);
    return guarded;
  } catch (e) {
    return null;
  }
}

function applyDOMChanges(
  changes: AutoExperimentVariation,
  nonce?: string,
  allowCustomJs?: boolean,
) {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const undo: (() => void)[] = [];
  if (changes.css) {
    const s = document.createElement("style");
    s.innerHTML = changes.css;
    document.head.appendChild(s);
    undo.push(() => s.remove());
  }
  if (changes.js) {
    const script = document.createElement("script");
    script.innerHTML = changes.js;
    if (nonce) {
      script.nonce = nonce;
    }
    document.head.appendChild(script);
    undo.push(() => script.remove());
  }
  if (changes.domMutations) {
    changes.domMutations.forEach((mutation) => {
      const selector = allowCustomJs
        ? mutation.selector
        : withoutScripts(mutation.selector);
      if (!selector) return;
      undo.push(
        mutate.declarative({ ...mutation, selector } as DeclarativeMutation)
          .revert,
      );
    });
  }
  return () => {
    undo.forEach((fn) => fn());
  };
}

// Options are read when used: the legacy bundles pass getters over ones a site can change later.
export function visualEditorPlugin(
  options: VisualEditorPluginOptions = {},
): Plugin {
  return (gb) =>
    addAutoExperimentHandler(gb, "visual", () => ({
      isBlocked: (experiment) =>
        !options.allowCustomJs && experiment.variations.some((v) => v.js),
      apply: (experiment, value) =>
        options.applyDomChangesCallback
          ? options.applyDomChangesCallback(value)
          : applyDOMChanges(
              value,
              options.jsInjectionNonce,
              options.allowCustomJs,
            ),
    }));
}
