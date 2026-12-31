# Narrow Screens and Phones

How to build front-end UI that works from a phone up to a wide desktop. Read it with [ui-components.md](ui-components.md) whenever you add or change a page, table, modal, panel, or anything that hovers, drags, or pins.

Most of this is already handled by the shared components. Use them, and the narrow layout comes with them. Write narrow-screen code by hand only when nothing below covers the case.

## Ground rules

- **Fix narrow without changing wide.** A change for small screens must leave the desktop layout as it was, unless the change is meant for every width.
- **Use the shared breakpoints** from `components/Layout/constants.ts`:
  - `PHONE_QUERY` (767px and below) is the phone layout. Modals become bottom sheets and page chrome tightens here.
  - `SMALL_PHONE_QUERY` (479px and below) is for the tightest squeeze, such as shortening a button label.
  - `NARROW_LAYOUT_BREAKPOINT_PX` (1180px) is where side rails stop sitting beside the page.
  - A one-off breakpoint is fine when a specific layout needs it. Give it a named constant and a reason.
- **Read breakpoints in React with `useMediaQuery`** from `@/hooks/useMediaQuery`. Prefer a CSS media or container query when only styling changes.
- **Touch is not the same as narrow.** A narrow desktop window still hovers, and a tablet is wide but can't hover. Gate hover behavior on `(hover: hover)` or `(hover: none)`, not on width.
- **Don't invent a narrow-only design.** Reuse the pattern a sibling page already uses on a phone. If none exists, build one into the shared component so other pages get it too.

## Pages

- **Cards and sections:** `Frame` and `SectionFrame` take `flushOnPhone` (the card spans the window edge to edge). `SectionFrame` also takes `bare` (no card at any width). Use these instead of overriding padding or borders.
- **Full-bleed content:** wrap something that should run past the page padding in `PageBleed` from `components/Layout/PageFrame`.
- **Details page title bars:** `DetailsPageHeader` stacks its own buttons under the name once they would wrap (`useStackedTitleBar`). On a phone the buttons share their row evenly, while links, ghost buttons and a split button's menu segment keep their size. Don't hand-build a title row.
- **Header actions that don't fit:** shorten the labels below `SMALL_PHONE_QUERY` (for example "Add items" becomes "Add"), and let the row wrap. Don't hide actions behind a phone-only menu.
- **Label and value rows:** use `SetupFieldRow`. Each row puts its label above its value when space runs out. When a whole form should switch at once, spread `stacksSetupRows` on its container.
- **Bottom bars** such as unsaved-changes bars use `useBottomBarClearance`, so the page can scroll its last content above them. Let their actions wrap to their own row.

## Tables

- **List page titles** use `ListPageTitle`, with the page's buttons in `actions`. Phones show the title only in the app header and keep the buttons at the top right. Check that the header names the page first.
- **List page tabs** set `narrowSize="sm"` on `TabsList`.
- **List search and filters** go in `SearchFilterRow`, with the menus in `CollapsibleFilters`: a row of menus, or on a phone a Filters button inside the search box, whose sheet has a section to expand for each menu. Build each menu with `FilterDropdown`, which handles both, rather than a `DropdownMenu`.
- **List pages** use `Table variant="list"`. Its header sticks under the app header, and it handles narrow widths itself.
- **Wide tables** set `scrollX` so they scroll sideways in their own region instead of squeezing columns. Add `pinScrollbar` for a tall table, so its sideways scrollbar stays on screen.
- **Pin the columns people need while scrolling:**
  - `stickyLastColumn` for a row's actions or row menu.
  - `stickyFirstColumn` for a comparison table whose first column names each row, such as archetype results. List pages don't pin their name column.
  - A pinned column shows a fade where content scrolls under it. Don't add your own shadow or border.
- **Full-width rows** such as empty states and loading rows use `TableViewportCell`. It stays the width of the visible area while the table scrolls.
- **Row menus** use `RowMenuTrigger` in a column `ROW_MENU_COLUMN_WIDTH` wide, both from `@/ui/DropdownMenu`.
- **Tables inside modals** stick their headers to the modal's scrolling body automatically. Don't set `stickyTopOffset` for them.

## Modals

- **Every modal is a bottom sheet on a phone.** `Modal` does this below `PHONE_QUERY`. A modal adds no phone-specific code for it.
- **Size for desktop as on main.** Pick `size` for the desktop layout; the sheet takes care of phones. An IDE-like workspace adds `fillOnPhone` to take over the phone's screen, and a blocking message with no page behind it uses `fillOnPhone="center"`; `size="fill"` is only for a view opened with a fullscreen button (see [Modals](ui-components.md#modals)).
- **Side-by-side panes** inside a modal stack on a phone, with the list or actions first and the details below. A pane divider that users drag must work on touch and have a visible grip.
- **Dense legacy views** that can't be made to fit yet, such as revision compare and audit history, may use the `PhoneScale` stopgap (`components/Layout/PhoneScale.module.scss`), which zooms them to 75% on phones. Don't use it for new UI.
- **Opening a sheet focuses the sheet, not its first field.** A focused field opens the phone keyboard over the sheet. Focus a field only when the user's next step is to type.

## Side panels and sheets

- **Side rails** use `CollapsiblePanelLayout` or `DetailsPanel`. Below `NARROW_LAYOUT_BREAKPOINT_PX` the rail overlays the page, and on a touch phone it becomes a sheet. A page can pass its own `narrowBreakpointPx` when its rail should stay docked longer.
- **Drawers** (`@/ui/Drawer`) need no phone code. Below `PHONE_QUERY` every drawer rises from the bottom whatever its `side`: `sm` and `md` as a sheet, `lg` and up over the whole screen. The close button always shows there.
- **Other sheets** use `BottomSheet`. It rises above the on-screen keyboard via `useVisibleViewport`. Tapping the page closes it, and it stays closed: never derive its open state from where the page is scrolled.
  Pass its title row as `header` when the rest can outgrow the sheet: it stays put over a `ScrollArea`.
- **On a touch phone, writing gets a tall sheet** (`BottomSheet` with `tall`, under `TOUCH_PHONE_QUERY`), with its actions in the header, clear of the keyboard. It leaves a strip of the page to tap away, so keep what's typed when it closes. `CommentComposer` does this when given `phoneSheet`. A narrow browser window has no keyboard to make room for, so it keeps the small editor.

## Touch

- **Nothing important appears only on hover.** A control revealed on hover must either show all the time under `(hover: none)`, or have a touch alternative, such as a view toggle. In that case, hide the hover control on touch screens and say why in a comment.
- **Tooltips are a convenience** that not everyone reads, especially on a phone. `ui/Tooltip` opens on a tap (`touchReveal`, on by default) unless the tap lands on something that acts on it, such as a button, link or field. So a tooltip on an enabled button never shows on a phone, and that's fine as long as the button still works. Set `touchReveal={false}` on a trigger that acts on a tap some other way, such as a clickable `div`.
- **Drag and drop:** use dnd-kit with a `TouchSensor` (or `PointerSensor`). Its sortable handles get `touch-action: none` globally, so a drag doesn't scroll the page. Keep drag handles big enough to grab.
- **Don't shrink controls below a usable touch target** to make something fit. Wrap or stack it instead. `PhoneScale` is the only exception.

## Edge cues

- A region that scrolls sideways shows where more content is hidden. Pinned table columns fade, and list-page tables use the shadow cue their component already draws. Use what the component draws rather than adding your own.
- A fade must not cover lines: header borders and row dividers stay solid through it.

## Check your change

- Check at 375px (a phone), at about 768px (a tablet), and at the width where the layout switches, both just above it and just below it.
- For layout, Chrome DevTools' responsive mode (the device toolbar) is enough. Only touch behavior, such as controls hidden until hover or tap-to-open tooltips, needs touch emulation, since a narrow desktop window still reports a mouse.
- In each, check for:
  - a page that scrolls sideways when it shouldn't;
  - text clipped instead of wrapped;
  - controls that only appear on hover;
  - a sticky header that hides content or leaves a gap;
  - the desktop layout left unchanged.
