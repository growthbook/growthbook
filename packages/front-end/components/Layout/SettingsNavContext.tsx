import {
  createContext,
  MutableRefObject,
  ReactNode,
  RefObject,
  useCallback,
  useContext,
  useEffect,
  useInsertionEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/router";
import useMediaQuery from "@/hooks/useMediaQuery";
import usePageAreaCrowded from "./usePageAreaCrowded";
import { isSettingsRoute } from "./sidebarNav";
import {
  SETTINGS_NAV_MIN_WIDTH_PX,
  SETTINGS_WIDE_MIN_PAGE_AREA_PX,
} from "./constants";

type SettingsNavContextValue = {
  query: string;
  setQuery: (query: string) => void;
  activeSection: string;
  setActiveSection: (id: string) => void;
  /** Section a click or link jumped to; the scroll spy shows it until the user scrolls. */
  pinnedSection: MutableRefObject<string | null>;
  pinSection: (id: string) => void;
  counts: Record<string, number>;
  setCount: (sectionId: string, count: number | null) => void;
  /** Sections with unsaved edits, published by SettingsFormProvider. */
  dirtySectionIds: string[];
  setDirtySectionIds: (ids: string[]) => void;
  searchRef: RefObject<HTMLInputElement>;
  navMode: "column" | "jumpMenu";
  /** The docked AI panel narrows Settings (html.settings-narrow). */
  crowded: boolean;
};

const SettingsNavContext = createContext<SettingsNavContextValue | null>(null);

export function SettingsNavProvider({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const inSettings = isSettingsRoute(useRouter().route);
  useEffect(() => {
    if (!inSettings) setQuery("");
  }, [inSettings]);
  const narrowWindow = useMediaQuery(
    `(max-width: ${SETTINGS_NAV_MIN_WIDTH_PX - 1}px)`,
  );
  const crowded = usePageAreaCrowded(
    SETTINGS_WIDE_MIN_PAGE_AREA_PX,
    inSettings,
  );
  const navMode: SettingsNavContextValue["navMode"] =
    narrowWindow || crowded ? "jumpMenu" : "column";
  // Only for the docked panel: below 1024px the stylesheets' own media
  // queries give the same layout, as they do in the old shell.
  const crowdedSettings = inSettings && crowded;
  // Before any layout effect: Next's route-change Head reads layout first,
  // and read without the class, entering Settings beside the docked panel
  // slides the page from the column nav's padding to the jump menu's.
  useInsertionEffect(() => {
    if (!crowdedSettings) return;
    const root = document.documentElement;
    root.classList.add("settings-narrow");
    return () => root.classList.remove("settings-narrow");
  }, [crowdedSettings]);

  const [activeSection, setActiveSection] = useState("");
  const [counts, setCounts] = useState<Record<string, number>>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const pinnedSection = useRef<string | null>(null);
  const pinSection = useCallback((id: string) => {
    pinnedSection.current = id;
    setActiveSection(id);
  }, []);

  const setCount = useCallback((id: string, count: number | null) => {
    setCounts((prev) => {
      if ((count === null && !(id in prev)) || prev[id] === count) return prev;
      const next = { ...prev };
      if (count === null) delete next[id];
      else next[id] = count;
      return next;
    });
  }, []);

  const [dirtySectionIds, setDirty] = useState<string[]>([]);
  const setDirtySectionIds = useCallback((ids: string[]) => {
    setDirty((prev) =>
      prev.length === ids.length && prev.every((id, i) => id === ids[i])
        ? prev
        : ids,
    );
  }, []);

  const value = useMemo(
    () => ({
      query,
      setQuery,
      activeSection,
      setActiveSection,
      pinnedSection,
      pinSection,
      counts,
      setCount,
      dirtySectionIds,
      setDirtySectionIds,
      searchRef,
      navMode,
      crowded: crowdedSettings,
    }),
    [
      query,
      activeSection,
      counts,
      setCount,
      dirtySectionIds,
      setDirtySectionIds,
      pinSection,
      navMode,
      crowdedSettings,
    ],
  );

  return (
    <SettingsNavContext.Provider value={value}>
      {children}
    </SettingsNavContext.Provider>
  );
}

export function useSettingsNarrow(): boolean {
  return useContext(SettingsNavContext)?.crowded === true;
}

export function useSettingsNav() {
  const ctx = useContext(SettingsNavContext);
  if (!ctx) {
    throw new Error("useSettingsNav must be used within SettingsNavProvider");
  }
  return ctx;
}
