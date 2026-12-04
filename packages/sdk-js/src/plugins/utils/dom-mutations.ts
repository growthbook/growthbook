import type { DOMMutation } from "../../types/growthbook";

type Position = { _parent: Element | null; _before: Element | null };
type Value = string | null | Position;

// "html", "class", "position", or an attribute's name
type Mutation = DOMMutation & { _prop: string; _els: Set<Element> };

// One property of one element, and every mutation that applies to it
type PropRecord = {
  _original: Value;
  _virtual: Value;
  _mutations: Mutation[];
  _observer: MutationObserver;
};

const validAttributeName = /^[a-zA-Z:_][a-zA-Z0-9:_.-]*$/;

const records = new WeakMap<Element, Map<string, PropRecord>>();
const mutations = new Set<Mutation>();
// Finds elements that show up after their mutation was added
let globalObserver: MutationObserver | undefined;
let htmlContainer: HTMLElement | undefined;

const isPosition = (value: Value): value is Position =>
  !!value && typeof value === "object";

const same = (a: Value, b: Value) =>
  isPosition(a) && isPosition(b)
    ? a._parent === b._parent && a._before === b._before
    : a === b;

// Never mutated, however a selector reaches them: changing a <script> that
// hasn't run (such as a JSON-LD block) can make it run, and a <base> decides
// where relative script URLs load from.
const isProtected = (el: Element) =>
  el.localName === "script" || el.localName === "base";

// An invalid selector matches nothing
function query(selector?: string): Element[] {
  try {
    return selector ? Array.from(document.querySelectorAll(selector)) : [];
  } catch (e) {
    return [];
  }
}

function read(el: Element, prop: string): Value {
  if (prop === "html") return el.innerHTML;
  if (prop === "position") {
    return { _parent: el.parentElement, _before: el.nextElementSibling };
  }
  const value = el.getAttribute(prop);
  return prop === "class" ? value || null : value;
}

function write(el: Element, prop: string, value: Value) {
  if (isPosition(value)) {
    // The observers can fire out of order, leaving `_before` outside `_parent`
    if (
      value._parent &&
      (!value._before || value._parent.contains(value._before))
    ) {
      value._parent.insertBefore(el, value._before);
    }
  } else if (prop === "html") {
    el.innerHTML = value || "";
  } else if (value === null) {
    el.removeAttribute(prop);
  } else {
    el.setAttribute(prop, value);
  }
}

function compute(prop: string, original: Value, muts: Mutation[]): Value {
  if (isPosition(original)) {
    let position = original;
    muts.forEach((m) => {
      const parent = query(m.parentSelector)[0];
      const before = m.insertBeforeSelector
        ? query(m.insertBeforeSelector)[0]
        : null;
      // A child inserted into a <script> that hasn't run can make it run
      if (parent && !isProtected(parent) && before !== undefined) {
        position = { _parent: parent, _before: before };
      }
    });
    return position;
  }

  if (prop === "class") {
    const classes = new Set((original || "").split(/\s+/).filter(Boolean));
    muts.forEach(({ action, value }) => {
      if (action === "set") classes.clear();
      if (!value) return;
      if (action === "remove") classes.delete(value);
      else classes.add(value);
    });
    return Array.from(classes).join(" ") || null;
  }

  let value: string | null = original;
  muts.forEach((m) => {
    value =
      m.action === "remove"
        ? null
        : (m.action === "set" || value === null ? "" : value) + (m.value ?? "");
  });
  if (prop !== "html") return value;

  // Serialized by the browser, so it can be compared with innerHTML later
  htmlContainer = htmlContainer || document.createElement("div");
  htmlContainer.innerHTML = value || "";
  return htmlContainer.innerHTML;
}

function run(el: Element, prop: string, record: PropRecord) {
  const value = compute(prop, record._original, record._mutations);
  record._virtual = value;
  if (!record._mutations.length) {
    record._observer.disconnect();
    const props = records.get(el);
    if (props) props.delete(prop);
  }
  if (!same(value, read(el, prop))) write(el, prop, value);
}

function getRecord(el: Element, prop: string): PropRecord {
  let props = records.get(el);
  if (!props) {
    props = new Map();
    records.set(el, props);
  }
  const existing = props.get(prop);
  if (existing) return existing;

  const value = read(el, prop);
  // Two mutations can undo each other forever, so cap the runs per second. A
  // move gets one: reacting sooner can undo it before the DOM has settled.
  const limit = prop === "position" ? 1 : 10;
  let recentRuns = 0;
  const record: PropRecord = {
    _original: value,
    _virtual: value,
    _mutations: [],
    // Re-applies the mutations when something else changes the property
    _observer: new MutationObserver(() => {
      if (recentRuns >= limit) return;
      recentRuns++;
      setTimeout(() => {
        recentRuns--;
      }, 1000);
      const current = read(el, prop);
      if (same(current, record._virtual)) return;
      record._original = current;
      run(el, prop, record);
    }),
  };
  record._observer.observe(
    (prop === "position" && el.parentNode) || el,
    prop === "position"
      ? { childList: true, subtree: true }
      : prop === "html"
        ? {
            childList: true,
            subtree: true,
            attributes: true,
            characterData: true,
          }
        : { attributes: true, attributeFilter: [prop] },
  );
  props.set(prop, record);
  return record;
}

function refresh(m: Mutation) {
  // Once a position mutation has an element to move, it stops looking for more
  if (m._prop === "position" && m._els.size === 1) return;
  query(m.selector).forEach((el) => {
    if (isProtected(el) || m._els.has(el)) return;
    m._els.add(el);
    const record = getRecord(el, m._prop);
    record._mutations.push(m);
    run(el, m._prop, record);
  });
}

// Applies the mutation to every element the selector matches, now or later, and
// keeps it applied when something else changes them. Returns a function that
// undoes it.
export function applyDOMMutation(mutation: DOMMutation): () => void {
  const { action } = mutation;
  const prop =
    mutation.attribute === "className" ? "class" : mutation.attribute;
  if (
    (action !== "append" && action !== "set" && action !== "remove") ||
    (prop === "html"
      ? action === "remove"
      : prop === "position"
        ? action !== "set" || !mutation.parentSelector
        : !validAttributeName.test(prop))
  ) {
    return () => {};
  }

  const m: Mutation = { ...mutation, _prop: prop, _els: new Set() };
  mutations.add(m);
  const observer = (globalObserver =
    globalObserver || new MutationObserver(() => mutations.forEach(refresh)));
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  refresh(m);

  return () => {
    m._els.forEach((el) => {
      const props = records.get(el);
      const record = props && props.get(prop);
      if (!record) return;
      const i = record._mutations.indexOf(m);
      if (i >= 0) record._mutations.splice(i, 1);
      run(el, prop, record);
    });
    m._els.clear();
    mutations.delete(m);
    if (!mutations.size) observer.disconnect();
  };
}
