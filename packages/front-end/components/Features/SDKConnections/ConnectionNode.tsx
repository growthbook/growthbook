import { ReactElement, ReactNode } from "react";

export default function ConnectionNode({
  children,
  title,
  first,
  last,
  vertical,
}: {
  children: ReactElement;
  title: ReactNode;
  first?: boolean;
  last?: boolean;
  // Stacked, its status and the line below it make the gap to the next node.
  vertical?: boolean;
}) {
  return (
    <div
      className={`appbox p-3 ${
        vertical ? "" : first ? "mr-3" : last ? "ml-3" : "mx-3"
      } text-center position-relative`}
      style={{
        zIndex: 10,
        overflow: "visible",
        maxWidth: "100%",
        ...(vertical && { margin: 0 }),
      }}
    >
      <h3>{title}</h3>
      {children}
    </div>
  );
}
