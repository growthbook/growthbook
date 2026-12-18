import {
  ComponentProps,
  FC,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box, Flex, IconButton, TextField } from "@radix-ui/themes";
import { PiX } from "react-icons/pi";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import Text from "@/ui/Text";
import {
  FEATURE_HEALTH_FILTER_OPTIONS,
  FEATURE_HEALTH_SEVERITIES,
  FEATURE_HEALTH_SEVERITY_FILTER_OPTIONS,
  FEATURE_HEALTH_STATES,
  FEATURE_STALE_FILTER_OPTIONS,
} from "@/services/health";
import { ExperimentDot } from "@/components/Experiment/TabbedPage/ExperimentStatusIndicator";
import { useEnvironments, useAttributeSchema } from "@/services/features";
import Tag from "@/components/Tags/Tag";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import { DropdownMenuItem } from "@/ui/DropdownMenu";
import CollapsibleFilters from "@/components/Search/CollapsibleFilters";
import { FiltersLaidOut } from "@/components/Search/filtersLaidOut";
import {
  BaseSearchFiltersProps,
  FilterItem,
  FilterDropdown,
  FilterSection,
  SearchFiltersItem,
  useSearchFiltersBase,
} from "@/components/Search/SearchFilters";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { Select, SelectItem } from "@/ui/Select";
import type { SyntaxFilter } from "@/services/search";

function setCompoundHasToken(
  searchStr: string,
  prefix: string,
  newValue: string | undefined,
  setSearchValue: (v: string) => void,
) {
  const tokens = searchStr.split(/\s+/).filter(Boolean);
  const filtered = tokens.filter((t) => {
    if (!t.startsWith("has:")) return true;
    return !t.slice(4).startsWith(prefix);
  });

  if (newValue !== undefined) {
    filtered.push(`has:${prefix}${encodeURIComponent(newValue)}`);
  }

  setSearchValue(filtered.join(" "));
}

function getCompoundHasValue(
  syntaxFilters: SyntaxFilter[],
  prefix: string,
): string | undefined {
  for (const filter of syntaxFilters) {
    if (filter.field !== "has") continue;
    for (const val of filter.values) {
      if (val.startsWith(prefix)) {
        return decodeURIComponent(val.slice(prefix.length));
      }
    }
  }
  return undefined;
}

// Remove a single env value from a field token in the raw search string.
// e.g. removeEnvValue("on:prod,staging off:dev", "on", "staging") → "on:prod off:dev"
function removeEnvValue(
  searchStr: string,
  field: string,
  value: string,
): string {
  const prefix = `${field}:`;
  return searchStr
    .split(/\s+/)
    .map((token) => {
      if (!token.startsWith(prefix)) return token;
      const values = token
        .slice(prefix.length)
        .split(",")
        .filter((v) => v !== value);
      return values.length > 0 ? `${prefix}${values.join(",")}` : "";
    })
    .filter(Boolean)
    .join(" ");
}

// Toggle a single env value within a field token in the raw search string.
// Adds the token if the field is absent; removes the value if already present.
function toggleEnvValue(
  searchStr: string,
  field: string,
  value: string,
): string {
  const prefix = `${field}:`;
  const tokens = searchStr.split(/\s+/).filter(Boolean);
  const idx = tokens.findIndex((t) => t.startsWith(prefix));
  if (idx === -1) {
    return [...tokens, `${prefix}${value}`].join(" ");
  }
  const values = tokens[idx].slice(prefix.length).split(",");
  const next = values.includes(value)
    ? values.filter((v) => v !== value)
    : [...values, value];
  const updated = [...tokens];
  if (next.length > 0) {
    updated[idx] = `${prefix}${next.join(",")}`;
  } else {
    updated.splice(idx, 1);
  }
  return updated.join(" ");
}

function HealthLabel({
  color,
  children,
}: {
  color: ComponentProps<typeof ExperimentDot>["color"];
  children: ReactNode;
}) {
  return (
    <Flex gap="1" align="center">
      <ExperimentDot color={color} />
      {children}
    </Flex>
  );
}

function EnvironmentRow({ children }: { children: ReactNode }) {
  const laidOut = useContext(FiltersLaidOut);
  return (
    <Box px={laidOut ? "0" : "2"} py={laidOut ? "0" : "1"} minWidth="220px">
      {children}
    </Box>
  );
}

// What to look for goes under the checkbox that asks for it.
function LaidOutContainsRow({
  label,
  active,
  toggle,
  children,
}: {
  label: string;
  active: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  return (
    <Flex direction="column" gap="2">
      <Checkbox
        label={label}
        weight="regular"
        value={active}
        setValue={toggle}
      />
      {active && children}
    </Flex>
  );
}

const ContainsTextRow: FC<{
  label: string;
  hasPrefix: string;
  placeholder: string;
  syntaxFilters: SyntaxFilter[];
  searchValue: string;
  setSearchValue: (v: string) => void;
}> = ({
  label,
  hasPrefix,
  placeholder,
  syntaxFilters,
  searchValue,
  setSearchValue,
}) => {
  const laidOut = useContext(FiltersLaidOut);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const currentValue = getCompoundHasValue(syntaxFilters, hasPrefix);
  const active = currentValue !== undefined;
  const [localValue, setLocalValue] = useState(currentValue ?? "");

  useEffect(() => {
    if (active) {
      setLocalValue(currentValue ?? "");
    }
  }, [active, currentValue]);

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [active]);

  const commit = useCallback(
    (val: string) => {
      setCompoundHasToken(searchValue, hasPrefix, val, setSearchValue);
    },
    [searchValue, hasPrefix, setSearchValue],
  );

  const toggle = () =>
    setCompoundHasToken(
      searchValue,
      hasPrefix,
      active ? undefined : "",
      setSearchValue,
    );
  const field = (
    <TextField.Root
      ref={inputRef}
      size={laidOut ? "2" : "1"}
      variant="surface"
      placeholder={placeholder}
      aria-label={label}
      value={localValue}
      onChange={(e) => {
        setLocalValue(e.target.value);
      }}
      onBlur={() => commit(localValue)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit(localValue);
      }}
      style={{ minWidth: 0 }}
    />
  );

  if (laidOut) {
    return (
      <LaidOutContainsRow label={label} active={active} toggle={toggle}>
        {field}
      </LaidOutContainsRow>
    );
  }

  if (active) {
    return (
      <Flex
        ref={rowRef}
        align="center"
        justify="between"
        gap="4"
        className="rt-reset rt-BaseMenuItem rt-DropdownMenuItem"
        onMouseEnter={() =>
          rowRef.current?.setAttribute("data-highlighted", "")
        }
        onMouseLeave={() => rowRef.current?.removeAttribute("data-highlighted")}
      >
        <Box style={{ cursor: "pointer" }} onClick={toggle}>
          <FilterItem item={label} exists={true} />
        </Box>
        {field}
      </Flex>
    );
  }

  return (
    <DropdownMenuItem
      onClick={(e) => {
        e.preventDefault();
        toggle();
      }}
    >
      <FilterItem item={label} exists={false} />
    </DropdownMenuItem>
  );
};

const ContainsSelectRow: FC<{
  label: string;
  hasPrefix: string;
  placeholder: string;
  options: { value: string; label: string }[];
  syntaxFilters: SyntaxFilter[];
  searchValue: string;
  setSearchValue: (v: string) => void;
}> = ({
  label,
  hasPrefix,
  placeholder,
  options,
  syntaxFilters,
  searchValue,
  setSearchValue,
}) => {
  const laidOut = useContext(FiltersLaidOut);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const currentValue = getCompoundHasValue(syntaxFilters, hasPrefix);
  const active = currentValue !== undefined;

  useEffect(() => {
    if (active) {
      requestAnimationFrame(() => {
        const trigger = wrapperRef.current?.querySelector("button");
        trigger?.focus();
      });
    }
  }, [active]);

  const toggle = () =>
    setCompoundHasToken(
      searchValue,
      hasPrefix,
      active ? undefined : "",
      setSearchValue,
    );
  const select = (
    <Select
      size={laidOut ? "md" : "sm"}
      variant="surface"
      placeholder={placeholder}
      value={currentValue ?? ""}
      setValue={(v) =>
        setCompoundHasToken(searchValue, hasPrefix, v, setSearchValue)
      }
      ref={wrapperRef}
      style={laidOut ? undefined : { minWidth: 100, maxWidth: 160 }}
      triggerClassName="overflow-hidden text-ellipsis"
    >
      {options.map((o) => (
        <SelectItem key={o.value} value={o.value}>
          {o.label}
        </SelectItem>
      ))}
    </Select>
  );

  if (laidOut) {
    return (
      <LaidOutContainsRow label={label} active={active} toggle={toggle}>
        {select}
      </LaidOutContainsRow>
    );
  }

  return (
    <DropdownMenuItem
      onClick={(e) => {
        e.preventDefault();
        toggle();
      }}
    >
      {active ? (
        <Flex
          align="center"
          justify="between"
          gap="4"
          style={{ width: "100%" }}
        >
          <FilterItem item={label} exists={true} />
          <Box onClick={(e) => e.stopPropagation()}>{select}</Box>
        </Flex>
      ) : (
        <FilterItem item={label} exists={false} />
      )}
    </DropdownMenuItem>
  );
};

const FeatureSearchFilters: FC<
  BaseSearchFiltersProps & {
    features: {
      tags?: string[];
      owner?: string;
      valueType: string;
      linkedExperiments?: string[];
    }[];
    hasArchived: boolean;
  }
> = ({
  searchInputProps,
  syntaxFilters,
  features,
  setSearchValue,
  hasArchived,
}) => {
  const notificationCenter = useNotificationCenter();
  const {
    dropdownFilterOpen,
    setDropdownFilterOpen,
    project,
    projects,
    updateQuery,
    collapsible,
    doesFilterExist,
  } = useSearchFiltersBase({
    searchInputProps,
    syntaxFilters,
    setSearchValue,
  });
  const environments = useEnvironments();
  const { getOwnerDisplay } = useUser();
  const { savedGroups } = useDefinitions();
  const attributeSchema = useAttributeSchema(false, project || undefined);

  const [expLookup, setExpLookup] = useState<
    Record<string, { name: string; type: string }>
  >({});
  const expLookupFetched = useRef(false);
  const { apiCall } = useAuth();

  const anyExpFilterActive =
    getCompoundHasValue(syntaxFilters, "experiment:") !== undefined ||
    getCompoundHasValue(syntaxFilters, "bandit:") !== undefined;
  useEffect(() => {
    if (!anyExpFilterActive || expLookupFetched.current) return;
    expLookupFetched.current = true;
    apiCall<{
      experiments: { id: string; name: string; type: string }[];
    }>("/experiments?project=&includeArchived=&type=")
      .then((res) => {
        const map: Record<string, { name: string; type: string }> = {};
        (res.experiments ?? []).forEach((e) => {
          map[e.id] = { name: e.name, type: e.type };
        });
        setExpLookup(map);
      })
      .catch(() => {
        expLookupFetched.current = false;
      });
  }, [anyExpFilterActive, apiCall]);

  const hasExpDefinitions = Object.keys(expLookup).length > 0;
  const { experimentOptions, banditOptions } = useMemo(() => {
    if (!hasExpDefinitions) return { experimentOptions: [], banditOptions: [] };
    const ids = new Set<string>();
    features.forEach((f) => f.linkedExperiments?.forEach((id) => ids.add(id)));
    const experiments: { value: string; label: string }[] = [];
    const bandits: { value: string; label: string }[] = [];
    for (const id of ids) {
      const info = expLookup[id];
      const label = info?.name || id;
      if (info?.type === "multi-armed-bandit") {
        bandits.push({ value: id, label });
      } else {
        experiments.push({ value: id, label });
      }
    }
    experiments.sort((a, b) => a.label.localeCompare(b.label));
    bandits.sort((a, b) => a.label.localeCompare(b.label));
    return { experimentOptions: experiments, banditOptions: bandits };
  }, [features, expLookup, hasExpDefinitions]);

  const availableTags = useMemo(() => {
    const tags: string[] = [];
    features.forEach((item) => {
      item.tags?.forEach((tag) => {
        if (!tags.includes(tag)) tags.push(tag);
      });
    });
    return tags;
  }, [features]);

  const owners = useMemo(() => {
    const set = new Set<string>();
    features.forEach((f) => {
      if (f.owner) set.add(getOwnerDisplay(f.owner));
    });
    return Array.from(set).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
  }, [features, getOwnerDisplay]);

  const availableFeatureTypes = useMemo(() => {
    const set = new Set<string>();
    features.forEach((f) => set.add(f.valueType));
    return Array.from(set);
  }, [features]);

  const allFeatureTypes: SearchFiltersItem[] = [
    {
      name: "Boolean",
      id: "feature-type-boolean",
      searchValue: "boolean",
      disabled: !availableFeatureTypes.includes("boolean"),
    },
    {
      name: "Number",
      id: "feature-type-number",
      searchValue: "number",
      disabled: !availableFeatureTypes.includes("number"),
    },
    {
      name: "String",
      id: "feature-type-string",
      searchValue: "string",
      disabled: !availableFeatureTypes.includes("string"),
    },
    {
      name: "JSON",
      id: "feature-type-json",
      searchValue: "json",
      disabled: !availableFeatureTypes.includes("json"),
    },
  ];

  // Atomically swap on:/off: for the same env so contradictory states can't persist.
  // updateQuery can't be called twice (stale closure), so we mutate the raw string directly.
  const updateEnvQuery = useCallback(
    (field: "on" | "off", envId: string) => {
      const oppositeField = field === "on" ? "off" : "on";
      let value = removeEnvValue(searchInputProps.value, oppositeField, envId);
      value = toggleEnvValue(value, field, envId);
      setSearchValue(value);
    },
    [searchInputProps.value, setSearchValue],
  );

  return (
    <CollapsibleFilters {...collapsible}>
      {!project && (
        <FilterDropdown
          filter="project"
          syntaxFilters={syntaxFilters}
          open={dropdownFilterOpen}
          setOpen={setDropdownFilterOpen}
          items={projects.map((p) => ({
            name: p.name,
            id: p.id,
            searchValue: p.name,
          }))}
          updateQuery={updateQuery}
          menuPlacement="end"
        />
      )}
      <FilterDropdown
        filter="owner"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={owners.map((o) => ({ name: o, id: o, searchValue: o }))}
        updateQuery={updateQuery}
        menuPlacement="end"
      />
      <FilterDropdown
        filter="tag"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={availableTags.map((t) => ({
          name: <Tag tag={t} key={t} skipMargin={true} variant="dot" />,
          id: t,
          searchValue: t,
        }))}
        updateQuery={updateQuery}
        menuPlacement="end"
      />
      <FilterDropdown
        filter="type"
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        items={allFeatureTypes}
        updateQuery={updateQuery}
        menuPlacement="end"
      />

      {/* Environment filter: per-env row with on/off toggles */}
      <FilterDropdown
        filter="on"
        heading="Environment"
        menuLabel="Filter by environment"
        chosen={syntaxFilters.flatMap((f) =>
          f.field === "on" || f.field === "off"
            ? f.values.map((v) => `${v} ${f.field}`)
            : [],
        )}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        updateQuery={updateQuery}
        menuPlacement="end"
      >
        {environments.map((e) => {
          const isOn = doesFilterExist("on", e.id, "");
          const isOff = doesFilterExist("off", e.id, "");
          return (
            <EnvironmentRow key={e.id}>
              <Flex align="center" gap="2">
                <Box style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                  <Text truncate>{e.id}</Text>
                </Box>
                <Flex align="center" gap="2">
                  <Button
                    size="md"
                    variant={isOn ? "soft" : "ghost"}
                    color="violet"
                    onClick={() => updateEnvQuery("on", e.id)}
                  >
                    <Text color="text-mid" weight="semibold">
                      On
                    </Text>
                  </Button>
                  <Button
                    size="md"
                    variant={isOff ? "soft" : "ghost"}
                    color="violet"
                    onClick={() => updateEnvQuery("off", e.id)}
                  >
                    <Text color="text-mid" weight="semibold">
                      Off
                    </Text>
                  </Button>
                  <IconButton
                    size="2"
                    variant="ghost"
                    color="gray"
                    style={{
                      visibility: isOn || isOff ? "visible" : "hidden",
                      marginLeft: 0,
                    }}
                    onClick={() => {
                      let value = removeEnvValue(
                        searchInputProps.value,
                        "on",
                        e.id,
                      );
                      value = removeEnvValue(value, "off", e.id);
                      setSearchValue(value);
                    }}
                  >
                    <PiX />
                  </IconButton>
                </Flex>
              </Flex>
            </EnvironmentRow>
          );
        })}
      </FilterDropdown>

      {/* Contains: rule content searches */}
      <FilterDropdown
        filter="contains"
        heading="Contains"
        menuLabel="Has..."
        chosen={[
          ["value:", "Value"],
          ["attribute:", "Attribute"],
          ["saved-group:", "Saved Group"],
          ["experiment:", "Experiment"],
          ["bandit:", "Bandit"],
        ].flatMap(([prefix, name]) =>
          getCompoundHasValue(syntaxFilters, prefix) === undefined
            ? []
            : [name],
        )}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        updateQuery={updateQuery}
        menuPlacement="end"
        items={[
          ["prerequisites", "Prerequisites"],
          ["dependents", "Dependents"],
          ["savedgroup", "Saved groups"],
          ["experiments", "Experiments & bandits"],
          ["ramp-schedule", "Active ramp-ups & schedules"],
        ].map(([id, name]) => ({ id, name, filter: "has", searchValue: id }))}
      >
        <FilterSection label="Contains specific..." />

        <ContainsTextRow
          label="Value"
          hasPrefix="value:"
          placeholder="Search values..."
          syntaxFilters={syntaxFilters}
          searchValue={searchInputProps.value}
          setSearchValue={setSearchValue}
        />
        <ContainsSelectRow
          label="Attribute"
          hasPrefix="attribute:"
          placeholder="Select..."
          options={attributeSchema.map((a) => ({
            value: a.property,
            label: a.property,
          }))}
          syntaxFilters={syntaxFilters}
          searchValue={searchInputProps.value}
          setSearchValue={setSearchValue}
        />
        <ContainsSelectRow
          label="Saved Group"
          hasPrefix="saved-group:"
          placeholder="Select..."
          options={savedGroups.map((sg) => ({
            value: sg.id,
            label: sg.groupName,
          }))}
          syntaxFilters={syntaxFilters}
          searchValue={searchInputProps.value}
          setSearchValue={setSearchValue}
        />
        <ContainsSelectRow
          label="Experiment"
          hasPrefix="experiment:"
          placeholder="Select..."
          options={experimentOptions}
          syntaxFilters={syntaxFilters}
          searchValue={searchInputProps.value}
          setSearchValue={setSearchValue}
        />
        <ContainsSelectRow
          label="Bandit"
          hasPrefix="bandit:"
          placeholder="Select..."
          options={banditOptions}
          syntaxFilters={syntaxFilters}
          searchValue={searchInputProps.value}
          setSearchValue={setSearchValue}
        />
      </FilterDropdown>

      <FilterDropdown
        filter="health"
        heading="Health"
        menuLabel={null}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        updateQuery={updateQuery}
        menuPlacement="end"
        items={[
          ...FEATURE_HEALTH_SEVERITY_FILTER_OPTIONS.map(({ value, label }) => ({
            id: value,
            section: "Severity",
            text: label,
            searchValue: value,
            name: (
              <HealthLabel color={FEATURE_HEALTH_SEVERITIES[value].color}>
                {label}
              </HealthLabel>
            ),
          })),
          ...FEATURE_HEALTH_FILTER_OPTIONS.map(({ value, label }) => ({
            id: value,
            section: "Issue",
            text: label,
            searchValue: value,
            name: (
              <HealthLabel color={FEATURE_HEALTH_STATES[value].color}>
                {label}
              </HealthLabel>
            ),
          })),
        ]}
      />

      <FilterDropdown
        filter="more"
        heading="More"
        menuLabel={null}
        syntaxFilters={syntaxFilters}
        open={dropdownFilterOpen}
        setOpen={setDropdownFilterOpen}
        updateQuery={updateQuery}
        menuPlacement="end"
        items={[
          ...(notificationCenter
            ? [
                {
                  id: "watched",
                  name: "Watched Feature Flags",
                  filter: "is",
                  searchValue: "watched",
                },
              ]
            : []),
          {
            id: "archived",
            name: "Archived features",
            filter: "is",
            searchValue: "archived",
            disabled: !hasArchived,
          },
          {
            id: "draft",
            name: "Has active draft",
            filter: "has",
            searchValue: "draft",
          },
          ...FEATURE_STALE_FILTER_OPTIONS.map(({ value, label }) => ({
            id: value,
            section: "Stale",
            name: label,
            filter: "is",
            searchValue: value,
          })),
        ]}
      />
    </CollapsibleFilters>
  );
};

export default FeatureSearchFilters;
