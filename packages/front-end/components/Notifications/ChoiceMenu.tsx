import { useState } from "react";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";

// One choice out of a few, as a filter menu that shows the one picked.
export default function ChoiceMenu<T extends string>({
  label,
  options,
  value,
  setValue,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  setValue: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu
      trigger={FilterHeading({
        heading: options.find((o) => o.value === value)?.label ?? label,
        open,
      })}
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
