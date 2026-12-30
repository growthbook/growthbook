import { useContext, useState } from "react";
import { PiCaretDown } from "react-icons/pi";
import {
  FiltersLaidOut,
  LaidOutFilter,
} from "@/components/Search/filtersLaidOut";
import { FilterHeading, FilterItem } from "@/components/Search/SearchFilters";
import Button from "@/ui/Button";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/ui/DropdownMenu";
import RadioGroup from "@/ui/RadioGroup";

// One choice out of a few, as a filter menu that shows the one picked.
export default function ChoiceMenu<T extends string>({
  label,
  options,
  value,
  setValue,
  quiet = false,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  setValue: (value: T) => void;
  // Small and gray, to sit among icon buttons.
  quiet?: boolean;
}) {
  const laidOut = useContext(FiltersLaidOut);
  const [open, setOpen] = useState(false);
  const heading = options.find((o) => o.value === value)?.label ?? label;
  if (laidOut) {
    return (
      <LaidOutFilter label={label} chosen={heading}>
        <RadioGroup
          options={options}
          value={value}
          setValue={(v) => setValue(v as T)}
        />
      </LaidOutFilter>
    );
  }
  return (
    <DropdownMenu
      trigger={
        quiet ? (
          <Button
            variant="ghost"
            color="gray"
            size="sm"
            icon={<PiCaretDown aria-hidden />}
            iconPosition="right"
          >
            {heading}
          </Button>
        ) : (
          FilterHeading({ heading, open })
        )
      }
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
