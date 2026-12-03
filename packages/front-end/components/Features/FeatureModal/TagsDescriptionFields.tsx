import { useId, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { PiPlus } from "react-icons/pi";
import AIRichTextField from "@/components/Markdown/AIRichTextField";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import TagsField from "./TagsField";

// A new flag's optional tags and description, each behind an add link.
export default function TagsDescriptionFields({
  tags,
  setTags,
  description,
  setDescription,
  onUploadingChange,
  ...marginProps
}: {
  tags: string[];
  setTags: (tags: string[]) => void;
  description: string;
  setDescription: (description: string) => void;
  // While true, an image in the description isn't in its value yet.
  onUploadingChange: (uploading: boolean) => void;
} & MarginProps) {
  const [hadTags] = useState(tags.length > 0);
  const [hadDescription] = useState(description.length > 0);
  const [showTags, setShowTags] = useState(hadTags);
  const [showDescription, setShowDescription] = useState(hadDescription);
  const descriptionLabelId = useId();

  return (
    <Flex direction="column" {...marginProps}>
      {showTags && (
        <TagsField value={tags} onChange={setTags} autoFocus={!hadTags} />
      )}
      {showDescription && (
        <Box mb="3">
          <Box id={descriptionLabelId} mb="1">
            <Text as="label" weight="semibold">
              Description
            </Text>
          </Box>
          <AIRichTextField
            value={description}
            onChange={setDescription}
            placeholder="Add context about this feature for your team"
            height="sm"
            collapsibleToolbar
            autoFocus={!hadDescription}
            onUploadingChange={onUploadingChange}
            ariaLabelledBy={descriptionLabelId}
          />
        </Box>
      )}
      <Flex gap="4">
        {!showTags && (
          <Link onClick={() => setShowTags(true)}>
            <Flex align="center" gap="1">
              <PiPlus />
              Tags
            </Flex>
          </Link>
        )}
        {!showDescription && (
          <Link onClick={() => setShowDescription(true)}>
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
