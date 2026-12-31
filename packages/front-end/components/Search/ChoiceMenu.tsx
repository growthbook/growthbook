import { useContext, useState } from "react";
import {
  FiltersLaidOut,
  LaidOutFilter,
} from "@/components/Search/filtersLaidOut";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import RadioGroup from "@/ui/RadioGroup";

export default function ChoiceMenu<T extends string>({
  label,
  options,
  value,
  setValue,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T | null;
  setValue: (value: T) => void;
}) {
  const laidOut = useContext(FiltersLaidOut);
  const [open, setOpen] = useState(false);
  const chosen = options.find((o) => o.value === value)?.label;
  if (laidOut) {
    return (
      <LaidOutFilter label={label} chosen={chosen ?? ""}>
        <RadioGroup
          options={options}
          value={value ?? ""}
          setValue={(v) => setValue(v as T)}
        />
      </LaidOutFilter>
    );
  }
  return (
    <DropdownMenu
      trigger={FilterHeading({ heading: chosen ?? label, open })}
      variant="soft"
      open={open}
      onOpenChange={setOpen}
      menuPlacement="end"
    >
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {options.map((o) => (
        <DropdownMenuItem
          key={o.value}
          onClick={() => {
            setOpen(false);
            if (o.value !== value) setValue(o.value);
          }}
        >
          <FilterItem item={o.label} exists={o.value === value} />
        </DropdownMenuItem>
      ))}
    </DropdownMenu>
  );
}
