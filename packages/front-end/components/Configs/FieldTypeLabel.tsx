import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import { SchemaField } from "shared/types/feature";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import ScrollArea from "@/ui/ScrollArea";
import TruncatedText from "@/ui/TruncatedText";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import {
  fieldSchemaPreview,
  fieldTypeLabel,
} from "@/components/Configs/fieldSchema";

// A field's type. A terse label (e.g. "advanced", "array", "enum<string>")
// hides the real shape and validation, so those open the full JSON Schema.
export default function FieldTypeLabel({
  field,
  inline = false,
}: {
  field: SchemaField | null;
  // In running text, rather than a table row's height.
  inline?: boolean;
}) {
  const schemaPreview = fieldSchemaPreview(field);

  return (
    <Flex
      align="center"
      gap="1"
      style={{ minHeight: inline ? undefined : 32, minWidth: 0 }}
    >
      <code
        style={{
          display: "flex",
          minWidth: 0,
          color: "var(--slate-9)",
          fontSize: "0.8em",
        }}
      >
        <TruncatedText maxWidth="100%" text={fieldTypeLabel(field)} />
      </code>
      {schemaPreview && (
        // Around the button, so its padding and keyboard focus open it.
        <Tooltip content="View JSON Schema">
          <span style={{ display: "inline-flex", flexShrink: 0 }}>
            <Popover
              side="left"
              align="start"
              showCloseButton
              triggerAsChild
              trigger={
                <IconButton
                  type="button"
                  variant="ghost"
                  color="gray"
                  size="1"
                  radius="full"
                  highContrast
                  aria-label="View JSON Schema"
                  style={{ flexShrink: 0 }}
                >
                  <PiMagnifyingGlass />
                </IconButton>
              }
              content={
                <Box style={{ maxWidth: 440 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      letterSpacing: 0.3,
                      textTransform: "uppercase",
                      color: "var(--slate-11)",
                      marginBottom: 6,
                    }}
                  >
                    JSON Schema
                  </div>
                  <ScrollArea
                    direction="both"
                    edgeCue="fade"
                    style={{
                      maxHeight: 360,
                      background: "var(--slate-a2)",
                      borderRadius: 6,
                    }}
                  >
                    <Box style={{ padding: "8px 10px" }}>
                      <InlineCode
                        language="json"
                        code={schemaPreview}
                        fontSize="12px"
                      />
                    </Box>
                  </ScrollArea>
                </Box>
              }
            />
          </span>
        </Tooltip>
      )}
    </Flex>
  );
}
