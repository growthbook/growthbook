import { useLayoutEffect, useRef } from "react";
import { components, GroupBase, MenuProps } from "react-select";

// Space kept between a menu and the window's edge.
const EDGE_GAP_PX = 8;

// A menu grows to its widest option, past its field; this stops it at the
// window's right edge, before it paints, and long options wrap.
export default function WindowBoundMenu<
  Option,
  IsMulti extends boolean,
  Group extends GroupBase<Option>,
>({ children, ...props }: MenuProps<Option, IsMulti, Group>) {
  // Inside the menu, to find it without taking over react-select's ref.
  const probe = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = probe.current?.parentElement;
    if (!menu) return;
    const room =
      document.documentElement.clientWidth -
      menu.getBoundingClientRect().left -
      EDGE_GAP_PX;
    menu.style.maxWidth = `${room}px`;
  });
  return (
    <components.Menu {...props}>
      <div ref={probe} style={{ display: "contents" }}>
        {children}
      </div>
    </components.Menu>
  );
}
