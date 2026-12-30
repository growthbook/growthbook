import { applyDOMMutation } from "../../src/plugins/utils/dom-mutations";

function sleep(ms = 20) {
  return new Promise((res) => setTimeout(res, ms));
}

let undo: (() => void)[] = [];
function mutate(
  selector: string,
  action: string,
  attribute: string,
  value?: string,
  position?: { parentSelector?: string; insertBeforeSelector?: string },
) {
  const revert = applyDOMMutation({
    selector,
    action,
    attribute,
    value,
    ...position,
  });
  undo.push(revert);
  return revert;
}
function revertAll() {
  for (let i = undo.length - 1; i >= 0; i--) undo[i]();
  undo = [];
}

describe("applyDOMMutation", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    revertAll();
  });

  it("mutates existing elements and reverts", async () => {
    const initial =
      '<div class="main"><h1>title</h1><p class="text green">wor</p></div><div class="smiley-face">:)</div>';
    document.body.innerHTML = initial;

    mutate("h1", "set", "html", "hello");
    mutate("h1", "append", "class", "title");
    mutate(".text", "remove", "class", "green");
    mutate(".text", "append", "html", "ld!");
    mutate("h1.title", "set", "title", "title");
    mutate("h1.title", "append", "data-growthbook", "");
    mutate("h1", "append", "class", "another");
    mutate(".smiley-face", "set", "position", undefined, {
      parentSelector: ".main",
    });
    await sleep();
    expect(document.body.innerHTML).toEqual(
      '<div class="main"><h1 class="title another" title="title" data-growthbook="">hello</h1><p class="text">world!</p><div class="smiley-face">:)</div></div>',
    );

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("moves elements - appending", async () => {
    const initial = '<div><h1>Hello</h1></div><div class="new-parent"></div>';
    document.body.innerHTML = initial;

    mutate("h1", "set", "position", undefined, {
      parentSelector: ".new-parent",
    });
    await sleep();
    expect(document.body.innerHTML).toEqual(
      '<div></div><div class="new-parent"><h1>Hello</h1></div>',
    );

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("moves elements - inserting between", async () => {
    const initial =
      '<div><h1>Hello</h1></div><div class="new-parent"><div class="before-me"></div></div>';
    document.body.innerHTML = initial;

    mutate("h1", "set", "position", undefined, {
      parentSelector: ".new-parent",
      insertBeforeSelector: ".before-me",
    });
    await sleep();
    expect(document.body.innerHTML).toEqual(
      '<div></div><div class="new-parent"><h1>Hello</h1><div class="before-me"></div></div>',
    );

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("doesn't move elements when the target doesn't exist", async () => {
    const initial = '<div><h1>Hello</h1></div><div class="new-parent"></div>';
    document.body.innerHTML = initial;

    mutate("h1", "set", "position", undefined, {
      parentSelector: ".new-parent",
      insertBeforeSelector: ".before-me",
    });
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);

    const beforeMe = document.createElement("div");
    beforeMe.classList.add("before-me");
    document.querySelector(".new-parent")?.appendChild(beforeMe);
    const withTarget =
      '<div><h1>Hello</h1></div><div class="new-parent"><div class="before-me"></div></div>';
    await sleep();
    expect(document.body.innerHTML).toEqual(withTarget);

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(withTarget);
  });

  it("ignores mutations it doesn't support", async () => {
    const initial = '<h1 class="a">foo</h1><div></div>';
    document.body.innerHTML = initial;

    mutate("h1", "set", "123", "blah");
    mutate("h1", "remove", "html");
    mutate("h1", "toggle", "class", "a");
    mutate("h1", "append", "position", undefined, { parentSelector: "div" });
    mutate("h1", "set", "position");
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("ignores an invalid selector without blocking other mutations", async () => {
    document.body.innerHTML = "<div></div>";

    expect(() => mutate("h1[", "set", "html", "bad")).not.toThrow();
    mutate("div", "set", "position", undefined, { parentSelector: "p[" });
    mutate("h1", "set", "html", "good");

    document.body.appendChild(document.createElement("h1"));
    await sleep();
    expect(document.body.innerHTML).toEqual("<div></div><h1>good</h1>");
  });

  it("reapplies changes when the element changes", async () => {
    document.body.innerHTML = "<p>original</p>";
    const el = document.querySelector("p") as HTMLElement;
    mutate("p", "set", "html", "new");
    await sleep();
    expect(el.innerHTML).toEqual("new");

    el.innerHTML = "new normal";
    await sleep();
    expect(el.innerHTML).toEqual("new");

    // Reverts to the latest value from outside, not the first one
    revertAll();
    await sleep();
    expect(el.innerHTML).toEqual("new normal");
  });

  it("reapplies on top of the latest value", async () => {
    document.body.innerHTML = '<h1 title="a">hello</h1>';
    const el = document.querySelector("h1") as HTMLElement;
    mutate("h1", "append", "html", "!");
    mutate("h1", "append", "title", "!");
    await sleep();
    expect(document.body.innerHTML).toEqual('<h1 title="a!">hello!</h1>');

    el.innerHTML = "world";
    el.title = "b";
    await sleep();
    expect(document.body.innerHTML).toEqual('<h1 title="b!">world!</h1>');
  });

  it("picks up text and child attribute changes when mutating html", async () => {
    const div = document.createElement("div");
    const text = document.createTextNode("foo");
    div.append(text);
    document.body.append(div);

    mutate("div", "set", "html", "bar");
    await sleep();
    text.nodeValue = "baz";
    await sleep();
    expect(div.innerHTML).toEqual("bar");

    mutate("div", "set", "html", "<p>bar</p>");
    await sleep();
    (document.querySelector("p") as HTMLElement).title = "foo";
    await sleep();
    expect(document.body.innerHTML).toEqual("<div><p>bar</p></div>");
  });

  it("handles appending invalid html", async () => {
    document.body.innerHTML = "<div></div>";
    const el = document.querySelector("div") as HTMLElement;
    mutate("div", "append", "html", "<b>foo");
    await sleep();

    el.innerHTML = "bar";
    await sleep();
    expect(el.innerHTML).toEqual("bar<b>foo</b>");
  });

  it("waits for elements to appear", async () => {
    document.body.innerHTML = "<div></div>";

    mutate("p", "set", "html", "bar");
    mutate("div", "append", "class", "foo");
    await sleep();
    expect(document.body.innerHTML).toEqual('<div class="foo"></div>');

    const p = document.createElement("p");
    p.innerHTML = "foo";
    const div2 = document.createElement("div");
    document.body.append(p, div2);
    await sleep();
    expect(document.body.innerHTML).toEqual(
      '<div class="foo"></div><p>bar</p><div class="foo"></div>',
    );
  });

  it("stops waiting for elements once reverted", async () => {
    mutate("h1", "set", "html", "bar");
    await sleep();
    revertAll();
    document.body.innerHTML = "<h1>foo</h1>";
    await sleep();
    expect(document.body.innerHTML).toEqual("<h1>foo</h1>");
  });

  it("sets, empties and removes attributes", async () => {
    const initial = '<p title="foo" lang="en" dir="ltr"></p>';
    document.body.innerHTML = initial;
    mutate("p", "set", "title", "bar");
    mutate("p", "set", "lang", "");
    mutate("p", "remove", "dir");
    mutate("p", "append", "id", "new");
    await sleep();
    expect(document.body.innerHTML).toEqual(
      '<p title="bar" lang="" id="new"></p>',
    );

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("ignores mutations that change nothing", async () => {
    const initial = '<h1 title="foo"></h1><p class="test">hello world</p>';
    document.body.innerHTML = initial;

    mutate("p", "append", "class", "test");
    mutate("p", "remove", "class", "foo");
    mutate("p", "set", "html", "hello world");
    mutate("h1", "set", "title", "foo");
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("handles conflicting mutations", async () => {
    document.body.innerHTML = "<div></div>";
    mutate("div", "set", "html", "foo");
    const revert2 = mutate("div", "set", "html", "bar");
    await sleep();
    expect(document.body.innerHTML).toEqual("<div>bar</div>");

    revert2();
    await sleep();
    expect(document.body.innerHTML).toEqual("<div>foo</div>");

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual("<div></div>");
  });

  it("applies class mutations in order", async () => {
    document.body.innerHTML = '<div class="foo"></div>';
    mutate("div", "append", "class", "bar");
    mutate("div", "set", "className", "baz");
    mutate("div", "append", "class", "last");
    await sleep();
    expect(document.body.innerHTML).toEqual('<div class="baz last"></div>');

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual('<div class="foo"></div>');
  });

  it("changes classes on SVG elements", async () => {
    const initial = '<svg class="a b"></svg>';
    document.body.innerHTML = initial;
    mutate("svg", "remove", "class", "a");
    mutate("svg", "append", "class", "c");
    await sleep();
    expect(document.body.innerHTML).toEqual('<svg class="b c"></svg>');

    revertAll();
    await sleep();
    expect(document.body.innerHTML).toEqual(initial);
  });

  it("can revert and mutate the same element quickly", async () => {
    document.body.innerHTML = "<div>foo</div>";
    const revert = mutate("div", "append", "class", "hello");
    await sleep();
    expect(document.body.innerHTML).toEqual('<div class="hello">foo</div>');

    revert();
    mutate("div", "append", "class", "hello");
    await sleep();
    expect(document.body.innerHTML).toEqual('<div class="hello">foo</div>');
  });

  it("never mutates <script> or <base>, whatever the selector", async () => {
    const protectedHtml =
      '<base href="/"><script type="application/ld+json">{}</script>' +
      '<script id="__NEXT_DATA__" type="application/json">{}</script>';
    document.body.innerHTML = protectedHtml + '<p class="text">hi</p>';

    // Selectors that reach a <script> without naming it
    mutate('[type="application/ld+json"]', "remove", "type");
    mutate("#__NEXT_DATA__", "set", "html", "x()");
    mutate("\\73 cript", "set", "src", "x.js");
    mutate("*", "append", "class", "all");
    mutate("base", "set", "href", "https://evil.example/");
    mutate("script", "set", "position", undefined, { parentSelector: "p" });
    // Moving an element into a <script>
    mutate(".text", "set", "position", undefined, { parentSelector: "script" });
    await sleep();
    expect(document.body.innerHTML).toEqual(
      protectedHtml + '<p class="text all">hi</p>',
    );

    // One that shows up later is left alone too
    const late = document.createElement("script");
    late.type = "application/json";
    document.body.appendChild(late);
    await sleep();
    expect(late.outerHTML).toEqual('<script type="application/json"></script>');
  });

  it("stops mutations that keep undoing each other", async () => {
    document.body.innerHTML = '<div id="a"><p>x</p></div>';
    const html = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "innerHTML",
    ) as PropertyDescriptor;
    let writes = 0;
    Object.defineProperty(Element.prototype, "innerHTML", {
      ...html,
      set(this: Element, value: string) {
        // Without a limit this never yields to the test, so fail it instead
        if (this.isConnected && ++writes > 100) throw new Error("runaway");
        html.set?.call(this, value);
      },
    });

    // The first writes a <p> with no class, the second adds one back
    mutate("#a", "set", "html", "<p>y</p>");
    mutate("p", "append", "class", "c");
    await sleep(100);
    Object.defineProperty(Element.prototype, "innerHTML", html);

    // The first write, then ten more
    expect(writes).toEqual(11);
    expect(document.body.innerHTML).toEqual(
      '<div id="a"><p class="c">y</p></div>',
    );
  });

  it("doesn't count changes that leave a mutation applied against its limit", async () => {
    document.body.innerHTML =
      '<div class="a"><h1>Hello</h1><ul></ul></div><div class="b"></div>';
    const moved =
      '<div class="a"><ul><li></li></ul></div><div class="b"><h1>Hello</h1></div>';
    const a = document.querySelector(".a") as HTMLElement;
    const h1 = document.querySelector("h1") as HTMLElement;

    // A move is re-applied once a second, and both the move itself and the
    // new <li> notify its observer without undoing it
    mutate("h1", "set", "position", undefined, { parentSelector: ".b" });
    await sleep();
    a.querySelector("ul")?.appendChild(document.createElement("li"));
    await sleep();
    expect(document.body.innerHTML).toEqual(moved);

    a.prepend(h1);
    await sleep();
    expect(document.body.innerHTML).toEqual(moved);
  });

  it("only watches the page while there are mutations", async () => {
    const observe = jest.spyOn(MutationObserver.prototype, "observe");
    const disconnect = jest.spyOn(MutationObserver.prototype, "disconnect");
    const watchingPage = () =>
      observe.mock.calls.filter(([node]) => node === document.documentElement)
        .length;

    document.body.innerHTML = "<div></div>";
    expect(watchingPage()).toEqual(0);

    const revert = mutate("div", "set", "title", "foo");
    expect(watchingPage()).toEqual(1);
    // One for the title attribute and one for the page
    revert();
    expect(disconnect).toHaveBeenCalledTimes(2);

    observe.mockRestore();
    disconnect.mockRestore();
  });
});
