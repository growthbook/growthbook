import { PiPencilSimple } from "react-icons/pi";
import Button, { Size } from "@/ui/Button";

export default function EditSqlButton({
  hasSql = true,
  onClick,
  disabled,
  size,
}: {
  hasSql?: boolean;
  onClick: () => void;
  disabled?: boolean;
  size?: Size;
}) {
  return (
    <Button
      variant="outline"
      size={size}
      icon={<PiPencilSimple />}
      onClick={onClick}
      disabled={disabled}
      style={{ whiteSpace: "nowrap" }}
    >
      {hasSql ? "Edit SQL" : "Add SQL"}
    </Button>
  );
}
