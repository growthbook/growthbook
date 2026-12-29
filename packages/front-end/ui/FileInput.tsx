import {
  ChangeEvent,
  FC,
  ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import { Box } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import styles from "./FileInput.module.scss";

interface FileInputProps {
  onChange: (e: ChangeEvent<HTMLInputElement>) => void;
  accept?: string;
  required?: boolean;
  placeholder?: string;
  name?: string;
  /** Names the control, and opens the picker when clicked. */
  label?: ReactNode;
}

const FileInput: FC<FileInputProps> = ({
  onChange,
  accept,
  required = false,
  placeholder = "Choose file...",
  name,
  label,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const id = useId();

  const previousFiles = useRef<FileList | null>(null);

  // Cancelling the picker keeps what was picked before.
  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    const restore = () => {
      if (previousFiles.current) input.files = previousFiles.current;
    };
    input.addEventListener("cancel", restore);
    return () => input.removeEventListener("cancel", restore);
  }, []);

  const handleClick = () => {
    fileInputRef.current?.click();
  };

  const innerOnChange = (e: ChangeEvent<HTMLInputElement>) => {
    setFileName(e.target.files?.[0]?.name || null);
    onChange(e);
  };

  return (
    <div>
      {label ? (
        <Box mb="2">
          <Text as="label" weight="medium" htmlFor={id}>
            <span id={`${id}-label`}>{label}</span>
          </Text>
        </Box>
      ) : null}
      <div
        onClick={handleClick}
        className={styles.control}
        role="button"
        tabIndex={0}
        aria-labelledby={label ? `${id}-label ${id}-name` : undefined}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleClick();
          }
        }}
      >
        <Button
          color="gray"
          variant="outline"
          size="sm"
          tabIndex={-1}
          stopPropagation
          onClick={handleClick}
        >
          Browse...
        </Button>
        <span
          id={`${id}-name`}
          className={clsx(styles.name, fileName === null && styles.placeholder)}
        >
          {fileName || placeholder}
        </span>
      </div>
      <input
        type="file"
        ref={fileInputRef}
        onChange={innerOnChange}
        accept={accept}
        required={required}
        name={name}
        id={id}
        // From the control or the label: so picking the same file again, e.g.
        // after editing it, still fires a change.
        onClick={(e) => {
          // A copy: clearing the input empties its FileList in place.
          const copy = new DataTransfer();
          Array.from(e.currentTarget.files ?? []).forEach((f) =>
            copy.items.add(f),
          );
          previousFiles.current = copy.files;
          e.currentTarget.value = "";
        }}
        className={styles.native}
        tabIndex={-1}
      />
    </div>
  );
};

export default FileInput;
