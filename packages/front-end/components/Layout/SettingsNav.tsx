import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import clsx from "clsx";
import { PiMagnifyingGlass, PiX } from "react-icons/pi";
import { IconButton } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import Badge from "@/ui/Badge";
import Heading from "@/ui/Heading";
import ScrollArea from "@/ui/ScrollArea";
import { TextField } from "@/ui/TextField";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  matchesSettingsQuery,
  ORG_PAGE_KEYWORDS,
  scrollToSettingsSection,
  SETTINGS_SECTIONS,
  tokenizeSettingsQuery,
} from "@/components/GeneralSettings/settingsSections";
import sectionStyles from "@/components/GeneralSettings/SettingsSection.module.scss";
import { useShowProductAnalyticsSettings } from "@/components/GeneralSettings/ProductAnalyticsSettings";
import {
  buildSidebarLinkFilterProps,
  settingsNavLink,
  SidebarLinkProps,
} from "./sidebarNav";
import { useNewAppShell } from "./newAppShellContext";
import { useSettingsNav } from "./SettingsNavContext";
import styles from "./SettingsNav.module.scss";

export function useSettingsPages(): SidebarLinkProps[] {
  const { permissions, superAdmin } = useUser();
  const { project, segments } = useDefinitions();
  const permissionsUtils = usePermissionsUtil();
  const gb = useGrowthBook();
  const filterProps = buildSidebarLinkFilterProps({
    permissionsUtils,
    permissions,
    superAdmin,
    gb,
    project,
    segments,
  });
  return (settingsNavLink.subLinks ?? []).filter(
    (l) => l.href !== "/settings" && (!l.filter || l.filter(filterProps)),
  );
}

function sectionIdForRoute(route: string, activeSection: string) {
  if (route === "/settings") return activeSection;
  if (route.startsWith("/importing")) return "import";
  return null;
}

export function useCurrentSettingsItem(): {
  page: SidebarLinkProps | null;
  section: (typeof SETTINGS_SECTIONS)[number] | null;
} {
  const { route } = useRouter();
  const { activeSection } = useSettingsNav();
  const page =
    useSettingsPages().find((l) => l.path.test(route.substring(1))) ?? null;
  const sectionId = page ? null : sectionIdForRoute(route, activeSection);
  return {
    page,
    section: SETTINGS_SECTIONS.find((s) => s.id === sectionId) ?? null,
  };
}

export function useSettingsSearchShortcut(onShortcut: () => void) {
  const onShortcutRef = useRef(onShortcut);
  onShortcutRef.current = onShortcut;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        e.preventDefault();
        onShortcutRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

export function SettingsNavBody({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter();
  const { query, setQuery, counts, searchRef, pinSection, dirtySectionIds } =
    useSettingsNav();
  const permissionsUtils = usePermissionsUtil();
  const current = useCurrentSettingsItem();
  const onGeneral = router.route === "/settings";
  const showGeneral = permissionsUtils.canManageOrgSettings();
  const tokens = tokenizeSettingsQuery(query);
  const hasQuery = tokens.length > 0;

  const showProductAnalyticsSettings = useShowProductAnalyticsSettings();
  const sections = SETTINGS_SECTIONS.filter(
    (s) =>
      (s.id !== "product-analytics" || showProductAnalyticsSettings) &&
      (!hasQuery || (counts[s.id] ?? 0) > 0),
  );
  const pages = useSettingsPages().filter(
    (l) =>
      !hasQuery ||
      matchesSettingsQuery(
        `${l.name} ${ORG_PAGE_KEYWORDS[l.href] ?? ""}`,
        tokens,
      ),
  );

  const cardTotal = Object.values(counts).reduce((a, b) => a + b, 0);
  const matchedSections = Object.values(counts).filter((n) => n > 0).length;
  const total = cardTotal + pages.length;
  const where = [
    matchedSections &&
      `${matchedSections} section${matchedSections === 1 ? "" : "s"}`,
    pages.length && `${pages.length} page${pages.length === 1 ? "" : "s"}`,
  ].filter(Boolean);
  const resultText = !total
    ? "No matches"
    : `${total} match${total === 1 ? "" : "es"} in ${where.join(" and ")}`;

  const [shortcutHint, setShortcutHint] = useState("");
  useEffect(() => {
    setShortcutHint(/Mac/.test(navigator.platform) ? "⌘" : "Ctrl");
  }, []);

  const onQueryChange = (q: string) => {
    setQuery(q);
    // Matches live on the General page, so typing elsewhere goes there.
    if (q.trim() && !onGeneral && showGeneral) router.push("/settings");
  };

  return (
    <>
      <TextField
        ref={searchRef}
        type="search"
        size="md"
        mx="3"
        mt="0"
        mb="2"
        aria-label="Search settings"
        placeholder="Search settings"
        prepend={<PiMagnifyingGlass aria-hidden="true" />}
        append={
          !query ? (
            <kbd
              className={styles.kbd}
              title={`${shortcutHint} / to search settings`}
              aria-label={`${shortcutHint} slash`}
            >
              <span>{shortcutHint}</span>
              <span>/</span>
            </kbd>
          ) : (
            <IconButton
              type="button"
              variant="ghost"
              color="gray"
              size="1"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <PiX />
            </IconButton>
          )
        }
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setQuery("");
        }}
      />
      {hasQuery && (
        <div className={styles.resultText} aria-live="polite">
          {resultText}
        </div>
      )}
      <ScrollArea className={styles.scroll}>
        <div className={styles.items}>
          {showGeneral && (
            <nav
              aria-label="General settings sections"
              className={styles.group}
            >
              <div className={styles.groupLabel}>General</div>
              {sections.map((s) => {
                const active = s.id === current.section?.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={clsx(styles.item, { [styles.active]: active })}
                    aria-current={active ? "location" : undefined}
                    onClick={() => {
                      onNavigate?.();
                      if (!onGeneral) {
                        router.push(`/settings#${s.id}`);
                        return;
                      }
                      pinSection(s.id);
                      scrollToSettingsSection(s.id);
                      // Keeps the hash shareable; scroll: false leaves the jump alone.
                      router.replace(`/settings#${s.id}`, undefined, {
                        shallow: true,
                        scroll: false,
                      });
                    }}
                  >
                    <span className={styles.itemLabel}>{s.title}</span>
                    {dirtySectionIds.includes(s.id) && (
                      <span
                        className={sectionStyles.unsavedDot}
                        role="img"
                        aria-label="Unsaved changes"
                      />
                    )}
                    {hasQuery && (
                      <Badge
                        color="gray"
                        variant="soft"
                        radius="full"
                        label={String(counts[s.id] ?? 0)}
                      />
                    )}
                  </button>
                );
              })}
              {hasQuery && !sections.length && (
                <div className={styles.empty}>No sections match.</div>
              )}
            </nav>
          )}
          {pages.length > 0 && (
            <nav aria-label="Organization settings" className={styles.group}>
              <div className={styles.groupLabel}>Organization</div>
              {pages.map((l) => {
                const active = l === current.page;
                return (
                  <Link
                    key={l.href}
                    href={l.href}
                    className={clsx(styles.item, { [styles.active]: active })}
                    aria-current={active ? "page" : undefined}
                    onClick={onNavigate}
                  >
                    <span className={styles.itemLabel}>{l.name}</span>
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      </ScrollArea>
    </>
  );
}

export default function SettingsNav() {
  const { searchRef } = useSettingsNav();
  const newShell = useNewAppShell() === true;
  useSettingsSearchShortcut(() => {
    searchRef.current?.focus();
    searchRef.current?.select();
  });
  return (
    <aside
      className={clsx(styles.nav, newShell && styles.followsSidebar)}
      aria-label="Settings navigation"
    >
      <div className={styles.header}>
        <Heading as="h2" size="2xl" mb="0">
          Settings
        </Heading>
      </div>
      <SettingsNavBody />
    </aside>
  );
}
