import { useEffect, useId, useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { PiPlus } from "react-icons/pi";
import AIRichTextField from "@/components/Markdown/AIRichTextField";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TagsField from "./TagsField";

// Optional tags and description, each behind an add link. Tags need `setTags`.
export default function TagsDescriptionFields({
  tags = [],
  setTags,
  description,
  setDescription,
  entityLabel = "Feature Flag",
  focusDescription = false,
  onUploadingChange,
  ...marginProps
}: {
  tags?: string[];
  setTags?: (tags: string[]) => void;
  description: string;
  setDescription: (description: string) => void;
  entityLabel?: string;
  focusDescription?: boolean;
  // While true, an image in the description isn't in its value yet.
  onUploadingChange: (uploading: boolean) => void;
} & MarginProps) {
  const [hadTags] = useState(tags.length > 0);
  const [hadDescription] = useState(description.length > 0);
  const [showTags, setShowTags] = useState(hadTags);
  const [showDescription, setShowDescription] = useState(
    hadDescription || focusDescription,
  );
  const descriptionLabelId = useId();

  const descriptionBox = useRef<HTMLDivElement>(null);
  const focusesDescription = !hadDescription || focusDescription;
  useEffect(() => {
    if (showDescription && focusesDescription) {
      descriptionBox.current?.scrollIntoView({ block: "nearest" });
    }
  }, [showDescription, focusesDescription]);

  // An upload can't report its end once the editor is gone.
  useEffect(() => () => onUploadingChange(false), [onUploadingChange]);

  return (
    <Flex direction="column" {...marginProps}>
      {setTags && showTags && (
        <TagsField value={tags} onChange={setTags} autoFocus={!hadTags} />
      )}
      {showDescription && (
        <Box mb="3" ref={descriptionBox}>
          <Box id={descriptionLabelId} mb="1">
            <Text as="label" weight="semibold">
              Description
            </Text>
          </Box>
          <AIRichTextField
            value={description}
            onChange={setDescription}
            placeholder={`Add context about this ${entityLabel} for your team`}
            height="sm"
            collapsibleToolbar
            autoFocus={focusesDescription}
            onUploadingChange={onUploadingChange}
            ariaLabelledBy={descriptionLabelId}
          />
        </Box>
      )}
      <Flex gap="4">
        {setTags && !showTags && (
          <Link aria-label="Add tags" onClick={() => setShowTags(true)}>
            <Flex align="center" gap="1">
              <PiPlus />
              Tags
            </Flex>
          </Link>
        )}
        {!showDescription && (
          <Link
            aria-label="Add description"
            onClick={() => setShowDescription(true)}
          >
            <Flex align="center" gap="1">
              <PiPlus />
              Description
            </Flex>
          </Link>
        )}
      </Flex>
    </Flex>
  );
}
