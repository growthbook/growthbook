import { KeyboardEvent, ReactElement, useId, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiCaretDown, PiCheck, PiSquaresFour } from "react-icons/pi";
import clsx from "clsx";
import Button from "@/ui/Button";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import TruncatedText from "@/ui/TruncatedText";
import { useUser } from "@/services/UserContext";
import {
  HomeDashboardItem,
  HomeProject,
  filterDashboards,
  moveActive,
} from "./dashboard";
import styles from "./Home.module.scss";

// A searchable combobox for picking the dashboard Home shows. Controlled: the
// pick goes up through onPick, and HomeDashboard stores it.
export default function DashboardPicker({
  dashboards,
  project,
  selected,
  onPick,
  onSetDefault,
}: {
  dashboards: readonly HomeDashboardItem[];
  project: HomeProject | null;
  // null when nothing resolves: the trigger asks for a choice.
  selected: HomeDashboardItem | null;
  onPick: (dashboardId: string) => void;
  // null hides the footer: the user can't update any Project.
  onSetDefault: (() => void) | null;
}): ReactElement {
  const id = useId();
  const { getOwnerDisplay } = useUser();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);

  const { defaults, all } = useMemo(
    () =>
      filterDashboards({
        dashboards,
        project,
        query,
        ownerName: (userId) => getOwnerDisplay(userId) || "",
      }),
    [dashboards, project, query, getOwnerDisplay],
  );
  // One flat list for the keyboard; the Project default can be in both groups.
  const options = [
    ...defaults.map((d) => ({ key: `default-${d.id}`, dashboard: d })),
    ...all.map((d) => ({ key: `all-${d.id}`, dashboard: d })),
  ];
  const optionId = (i: number) => `${id}-option-${i}`;

  const setOpenAndReset = (next: boolean) => {
    setOpen(next);
    setQuery("");
    setActive(-1);
  };
  const pick = (dashboardId: string) => {
    onPick(dashboardId);
    setOpenAndReset(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = moveActive(
        active,
        options.length,
        e.key === "ArrowDown" ? 1 : -1,
      );
      setActive(next);
      document
        .getElementById(optionId(next))
        ?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && options[active]) {
      e.preventDefault();
      pick(options[active].dashboard.id);
    }
    // Esc is Radix's: it closes and returns focus to the trigger.
  };

  const renderGroup = (
    slug: string,
    label: string,
    items: HomeDashboardItem[],
    offset: number,
  ) =>
    items.length ? (
      <Box role="group" aria-labelledby={`${id}-group-${slug}`}>
        <Box px="3" pt="2" pb="1" id={`${id}-group-${slug}`}>
          <Text size="sm" weight="semibold" color="text-low">
            {label}
          </Text>
        </Box>
        {items.map((d, i) => {
          const index = offset + i;
          const isSelected = d.id === selected?.id;
          const owner = getOwnerDisplay(d.userId);
          return (
            <Flex
              key={options[index].key}
              id={optionId(index)}
              role="option"
              aria-selected={isSelected}
              align="center"
              gap="2"
              className={clsx(styles.pickerOption, {
                [styles.active]: index === active,
              })}
              onPointerMove={() => setActive(index)}
              // Keeps focus in the search box.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(d.id)}
            >
              <Flex direction="column" minWidth="0" flexGrow="1">
                <TruncatedText
                  text={d.title}
                  weight={isSelected ? "semibold" : "regular"}
                  color="text-high"
                  // The search box keeps focus; options are never tab stops.
                  focusable={false}
                />
                {owner ? (
                  <TruncatedText
                    text={owner}
                    size="sm"
                    color="text-mid"
                    focusable={false}
                  />
                ) : null}
              </Flex>
              {isSelected ? (
                <PiCheck aria-hidden className={styles.pickerCheck} />
              ) : null}
            </Flex>
          );
        })}
      </Box>
    ) : null;

  return (
    // Caps the trigger, which truncates the title to fit.
    <Box maxWidth="320px" minWidth="0">
      <Popover
        open={open}
        onOpenChange={setOpenAndReset}
        align="start"
        sideOffset={4}
        showArrow={false}
        ariaLabel="Choose a dashboard"
        flush
        width={380}
        trigger={
          <Button
            variant="outline"
            color="gray"
            aria-label={
              selected ? `Dashboard: ${selected.title}` : "Choose a dashboard"
            }
            icon={<PiSquaresFour />}
            truncate
          >
            <Flex align="center" gap="2" minWidth="0">
              <Text weight={selected ? "semibold" : "regular"} truncate>
                {selected?.title ?? "Choose a dashboard"}
              </Text>
              <PiCaretDown aria-hidden />
            </Flex>
          </Button>
        }
        content={
          <Flex direction="column">
            <Box p="2">
              <TextField
                role="combobox"
                aria-label="Search dashboards"
                aria-expanded
                aria-controls={options.length ? `${id}-listbox` : undefined}
                aria-autocomplete="list"
                aria-activedescendant={
                  options[active] ? optionId(active) : undefined
                }
                placeholder="Search dashboards"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(-1);
                }}
                onKeyDown={onKeyDown}
              />
            </Box>
            {options.length ? (
              <Box
                id={`${id}-listbox`}
                role="listbox"
                aria-label="Dashboards"
                className={styles.pickerList}
              >
                {renderGroup("defaults", "Defaults", defaults, 0)}
                {renderGroup("all", "All dashboards", all, defaults.length)}
              </Box>
            ) : (
              <Box px="3" py="4" role="status">
                {query.trim() ? (
                  <>
                    <Text as="p" color="text-high">
                      No dashboards match &quot;{query.trim()}&quot;
                    </Text>
                    <Text as="p" size="sm" color="text-mid">
                      Try a different name or owner.
                    </Text>
                  </>
                ) : (
                  <Text as="p" color="text-high">
                    No dashboards yet
                  </Text>
                )}
              </Box>
            )}
            {onSetDefault ? (
              <Flex justify="end" p="2" className={styles.pickerFooter}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setOpenAndReset(false);
                    onSetDefault();
                  }}
                >
                  Set Project default…
                </Button>
              </Flex>
            ) : null}
          </Flex>
        }
      />
    </Box>
  );
}
