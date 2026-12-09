import { KeyboardEvent, ReactElement, useId, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import {
  PiCaretDown,
  PiCheck,
  PiMagnifyingGlass,
  PiSquaresFour,
} from "react-icons/pi";
import clsx from "clsx";
import { isDashboardEligibleAsProjectDefault } from "shared/enterprise";
import Badge from "@/ui/Badge";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import { TextField } from "@/ui/TextField";
import Tooltip from "@/ui/Tooltip";
import TruncatedText from "@/ui/TruncatedText";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";
import {
  HomeDashboardItem,
  HomeProject,
  dashboardDetail,
  filterDashboards,
  moveActive,
} from "./dashboard";
import styles from "./Home.module.scss";

export default function DashboardPicker({
  dashboards,
  project,
  projects,
  selected,
  pickActive,
  onPick,
  onClearPick,
  onSetDefault,
  onSetAsDefault,
}: {
  dashboards: readonly HomeDashboardItem[];
  project: (HomeProject & { name: string }) | null;
  projects: readonly (HomeProject & { name: string })[];
  selected: HomeDashboardItem | null;
  pickActive: boolean;
  onPick: (dashboardId: string) => void;
  onClearPick: () => void;
  // Opens the Set Project default dialog.
  onSetDefault: (() => void) | null;
  // Makes a dashboard the current Project's default, when the user may.
  onSetAsDefault: ((dashboardId: string) => Promise<void>) | null;
}): ReactElement {
  const id = useId();
  const { getOwnerDisplay } = useUser();
  const { getProjectById } = useDefinitions();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [error, setError] = useState<string | null>(null);

  const { defaults, all } = useMemo(
    () =>
      filterDashboards({
        dashboards,
        project,
        projects,
        selectedId: selected?.id ?? null,
        query,
        ownerName: (userId) => getOwnerDisplay(userId) || "",
      }),
    [dashboards, project, projects, selected?.id, query, getOwnerDisplay],
  );
  // Keyboard movement runs across both groups as one list.
  const options = [...defaults.map((o) => o.dashboard), ...all];
  const optionId = (i: number) => `${id}-option-${i}`;

  const setOpenAndReset = (next: boolean) => {
    setOpen(next);
    setQuery("");
    setActive(-1);
    setError(null);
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
      pick(options[active].id);
    }
  };

  const renderOption = (
    d: HomeDashboardItem,
    index: number,
    defaultOption: (typeof defaults)[number] | null,
  ) => {
    const isSelected = d.id === selected?.id;
    const firstProject = d.projects?.[0];
    const detail = dashboardDetail({
      shareLevel: d.shareLevel,
      owner: getOwnerDisplay(d.userId) || "",
      defaultFor: defaultOption?.projectName ?? null,
      projectName: firstProject
        ? (getProjectById(firstProject)?.name ?? null)
        : null,
    });
    const canSetAsDefault =
      !defaultOption &&
      index === active &&
      !!onSetAsDefault &&
      !!project &&
      isDashboardEligibleAsProjectDefault(d, project.id);
    return (
      <Flex
        key={d.id}
        id={optionId(index)}
        role="option"
        aria-selected={isSelected}
        align="center"
        gap="2"
        className={clsx(styles.pickerOption, {
          [styles.active]: index === active,
        })}
        onPointerMove={() => setActive(index)}
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => pick(d.id)}
      >
        <PiSquaresFour aria-hidden className={styles.pickerIcon} />
        <Flex direction="column" minWidth="0" flexGrow="1">
          <TruncatedText
            text={d.title}
            weight={isSelected ? "semibold" : "regular"}
            color="text-high"
            focusable={false}
          />
          {detail ? (
            <TruncatedText
              text={detail}
              size="sm"
              color="text-mid"
              focusable={false}
            />
          ) : null}
        </Flex>
        {defaultOption ? (
          <Badge label={defaultOption.label} color="violet" variant="soft" />
        ) : null}
        {canSetAsDefault ? (
          // Not reachable by Tab, since options use aria-activedescendant.
          // Keyboard users have Set Project default… in the footer.
          <Button
            variant="outline"
            size="xs"
            tabIndex={-1}
            stopPropagation
            setError={setError}
            onClick={() => onSetAsDefault(d.id)}
          >
            Set as default
          </Button>
        ) : null}
        {isSelected ? (
          <PiCheck aria-hidden className={styles.pickerCheck} />
        ) : null}
      </Flex>
    );
  };

  const renderGroup = (
    label: string,
    items: [HomeDashboardItem, (typeof defaults)[number] | null][],
    offset: number,
  ) =>
    items.length ? (
      <Box role="group" aria-labelledby={`${id}-${label}`}>
        <Box id={`${id}-${label}`} className={styles.pickerGroupLabel}>
          <Text
            size="inherit"
            weight="semibold"
            color="text-low"
            textTransform="uppercase"
          >
            {label}
          </Text>
        </Box>
        {items.map(([d, defaultOption], i) =>
          renderOption(d, offset + i, defaultOption),
        )}
      </Box>
    ) : null;

  const status = pickActive
    ? "Showing: your pick"
    : selected && project
      ? "Showing: Project default"
      : null;

  return (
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
                prepend={<PiMagnifyingGlass aria-hidden />}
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
                {renderGroup(
                  "Defaults",
                  defaults.map((o) => [o.dashboard, o]),
                  0,
                )}
                {renderGroup(
                  "All dashboards",
                  all.map((d) => [d, null]),
                  defaults.length,
                )}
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
            {error ? (
              <Box px="3" pb="2">
                <HelperText status="error">{error}</HelperText>
              </Box>
            ) : null}
            <Flex
              align="center"
              justify="between"
              gap="3"
              px="3"
              py="2"
              className={styles.pickerFooter}
            >
              <Text size="sm" color="text-mid">
                {status}
              </Text>
              <Flex align="center" gap="3">
                {pickActive ? (
                  <Link
                    size="sm"
                    onClick={() => {
                      onClearPick();
                      setOpenAndReset(false);
                    }}
                  >
                    Clear my pick
                  </Link>
                ) : null}
                <Tooltip
                  content="You need permission to edit a Project to set its default dashboard."
                  enabled={!onSetDefault}
                >
                  <span tabIndex={onSetDefault ? undefined : 0}>
                    <Link
                      size="sm"
                      disabled={!onSetDefault}
                      onClick={() => {
                        setOpenAndReset(false);
                        onSetDefault?.();
                      }}
                    >
                      Set Project default…
                    </Link>
                  </span>
                </Tooltip>
              </Flex>
            </Flex>
          </Flex>
        }
      />
    </Box>
  );
}
