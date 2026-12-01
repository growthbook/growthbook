import React, {
  createContext,
  MutableRefObject,
  useContext,
  useRef,
  useState,
} from "react";
import type { AutoCollapseTrigger } from "./sidebarAutoCollapse";

type Props = {
  children: React.ReactNode;
};
/** What the sidebar keeps while the lite layouts replace it. */
export type SidebarMemory = {
  /** Triggers you expanded it over (sidebarAutoCollapse.ts). */
  expandedOver: AutoCollapseTrigger[];
};

type Context = {
  open: boolean;
  setOpen: React.Dispatch<boolean>;
  memory: MutableRefObject<SidebarMemory>;
  /** Whether the new sidebar shows collapsed, as it sets on <html>; null until one mounts. */
  navCollapsed: boolean | null;
  setNavCollapsed: React.Dispatch<boolean>;
};

const SidebarOpenContext = createContext<Context | null>(null);

export const SidebarOpenProvider = ({ children }: Props) => {
  const [open, setOpen] = useState(false);
  const memory = useRef<SidebarMemory>({ expandedOver: [] });
  const [navCollapsed, setNavCollapsed] = useState<boolean | null>(null);
  return (
    <SidebarOpenContext.Provider
      value={{ open, setOpen, memory, navCollapsed, setNavCollapsed }}
    >
      {children}
    </SidebarOpenContext.Provider>
  );
};

export const useSidebarOpen = () => {
  const context = useContext(SidebarOpenContext);

  if (!context)
    throw new Error(
      "SidebarOpen must be called from within the SidebarOpenProvider",
    );

  return context;
};
