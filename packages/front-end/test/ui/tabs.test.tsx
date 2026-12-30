import { Theme } from "@radix-ui/themes";
import { fireEvent, render, screen } from "@testing-library/react";
import { Tabs, TabsList, TabsTrigger } from "@/ui/Tabs";

const TABS = ["one", "two", "three", "four", "five", "six"];

beforeEach(() => {
  // Every tab as wide as the list, so only the open one fits.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: 100,
    height: 20,
    top: 0,
    right: 100,
    bottom: 20,
    left: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("reaches a searched tab in the More menu from the keyboard", async () => {
  render(
    <Theme>
      <Tabs defaultValue="one">
        <TabsList>
          {TABS.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {tab}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </Theme>,
  );
  fireEvent.keyDown(screen.getByRole("button", { name: /More/ }), {
    key: "Enter",
  });
  const search = await screen.findByLabelText("Search tabs");
  search.focus();
  fireEvent.change(search, { target: { value: "fi" } });
  fireEvent.keyDown(search, { key: "ArrowDown" });

  const match = screen.getByRole("menuitem", { name: "five" });
  expect(document.activeElement).toBe(match);
  fireEvent.keyDown(match, { key: "ArrowUp" });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(match, { key: "Enter" });
  expect(
    screen.getByRole("tab", { name: /five/, selected: true }),
  ).toBeTruthy();
});
