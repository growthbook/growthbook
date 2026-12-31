import { ReactNode } from "react";
import Button from "@/ui/Button";
import Drawer from "@/ui/Drawer";

export default function FlowMessage({
  header,
  children,
  actions,
  close,
}: {
  header: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  close?: () => void;
}) {
  return (
    <>
      {header}
      <Drawer.Body>{children}</Drawer.Body>
      {close || actions ? (
        <Drawer.Footer>
          {close ? (
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
          ) : null}
          {actions}
        </Drawer.Footer>
      ) : null}
    </>
  );
}
