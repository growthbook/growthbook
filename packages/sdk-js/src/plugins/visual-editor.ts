import type {
  ApplyDomChangesCallback,
  AutoExperimentVariation,
  Plugin,
} from "../types/growthbook";
import { addAutoExperimentHandler } from "./utils/auto-experiments";
import { applyDOMMutation } from "./utils/dom-mutations";

export type VisualEditorPluginOptions = {
  /**
   * Custom JavaScript runs with full access to the page. Without this, an
   * experiment where any variation has custom JavaScript doesn't run.
   */
  allowCustomJs?: boolean;
  jsInjectionNonce?: string;
  applyDomChangesCallback?: ApplyDomChangesCallback;
};

function applyDOMChanges(changes: AutoExperimentVariation, nonce?: string) {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const undo: (() => void)[] = [];
  if (changes.css) {
    const s = document.createElement("style");
    s.innerHTML = changes.css;
    document.head.appendChild(s);
    undo.push(() => s.remove());
  }
  if (changes.js && changes.js.trim()) {
    const script = document.createElement("script");
    script.innerHTML = changes.js;
    if (nonce) {
      script.nonce = nonce;
    }
    document.head.appendChild(script);
    undo.push(() => script.remove());
  }
  if (changes.domMutations) {
    // applyDOMMutation never touches <script> or <base>
    changes.domMutations.forEach((mutation) => {
      undo.push(applyDOMMutation(mutation));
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
      // Whitespace isn't custom JavaScript, the same as hasCustomJs in the app
      isBlocked: (experiment) =>
        !options.allowCustomJs &&
        experiment.variations.some((v) => v.js && v.js.trim()),
      apply: (experiment, value) =>
        options.applyDomChangesCallback
          ? options.applyDomChangesCallback(value)
          : applyDOMChanges(value, options.jsInjectionNonce),
    }));
}
