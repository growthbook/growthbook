import { Flex } from "@radix-ui/themes";
import { StylesConfig } from "react-select";
import MultiSelectField from "@/ui/MultiSelectField";
import Text from "@/ui/Text";
import OptionCheck from "@/components/Forms/OptionCheck";
import { ColorOption } from "@/components/Tags/TagsInput";

const ALL = "__all_remote_groups__";

// Matches the "All Environments" chip in RuleEnvironmentScopeField.
const chipStyles: StylesConfig<ColorOption, true> = {
  multiValue: (base, { data }) =>
    data.value === ALL
      ? {
          ...base,
          backgroundColor: "transparent",
          borderRadius: 0,
          borderRight: "1px solid var(--gray-a6)",
          paddingRight: 8,
          marginRight: 12,
        }
      : base,
};

export default function RemoteSavedGroupsField({
  groups,
  value,
  setValue,
}: {
  groups: { id: string; name: string }[];
  value: string[];
  setValue: (ids: string[]) => void;
}) {
  const ids = groups.map((g) => g.id);
  const allOn = ids.length > 0 && ids.every((id) => value.includes(id));
  const isChecked = (v: string) => (v === ALL ? allOn : value.includes(v));
  const selected = [
    ...(allOn ? [ALL] : []),
    ...ids.filter((id) => value.includes(id)),
  ];

  return (
    <MultiSelectField
      legacyHeight
      aria-label="Remote saved groups"
      value={selected}
      options={[
        { label: "", options: [{ label: "All remote groups", value: ALL }] },
        {
          label: "",
          options: groups.map((g) => ({ label: g.name, value: g.id })),
        },
      ]}
      hideSelectedOptions={false}
      isSearchable={false}
      isOptionChecked={isChecked}
      onChange={(next, action) => {
        if (action === "clear") return setValue([]);
        const clicked =
          next.find((v) => !selected.includes(v)) ??
          selected.find((v) => !next.includes(v));
        if (!clicked) return;
        if (clicked === ALL) return setValue(allOn ? [] : ids);
        setValue(
          ids.filter((id) =>
            id === clicked ? !value.includes(id) : value.includes(id),
          ),
        );
      }}
      customStyles={chipStyles}
      formatOptionLabel={(option, meta) => {
        if (meta.context !== "menu") {
          return option.value === ALL ? (
            <Text weight="semibold">{option.label}</Text>
          ) : (
            option.label
          );
        }
        return (
          <Flex align="center" gap="2">
            <OptionCheck
              checked={isChecked(option.value)}
              implied={allOn && option.value !== ALL}
            />
            {option.label}
          </Flex>
        );
      }}
      placeholder="Not in any remote group"
      sort={false}
      showCopyButton={false}
      containerClassName="w-full"
    />
  );
}
