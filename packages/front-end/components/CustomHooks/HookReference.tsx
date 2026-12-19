import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import type { AceCompletion } from "@/components/Forms/CodeTextArea";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

type FieldsAt = (path: string) => AceCompletion[];

const CARET_WIDTH = "calc(1em + var(--space-1))";
const NAME_COLOR = { color: "var(--violet-11)" };

function VariableLabel({ name, type }: { name: string; type: string }) {
  return (
    <Flex align="baseline" gap="2" minWidth="0" style={NAME_COLOR}>
      <Text size="sm" weight="semibold" mono truncate>
        {name}
      </Text>
      <Text size="sm" color="text-low" mono whiteSpace="nowrap">
        {type}
      </Text>
    </Flex>
  );
}

function Variable({
  name,
  type,
  path,
  description,
  details,
  fieldsAt,
}: {
  name: string;
  type: string;
  path: string;
  description?: string;
  details?: string;
  fieldsAt: FieldsAt;
}) {
  const [open, setOpen] = useState(false);
  const ownFields = fieldsAt(path);
  const fieldsPath = ownFields.length ? path : `${path}[]`;
  const fields = ownFields.length ? ownFields : fieldsAt(fieldsPath);

  return (
    <Box>
      {fields.length ? (
        <CollapseTrigger open={open} onOpenChange={setOpen} caret="start">
          <VariableLabel name={name} type={type} />
        </CollapseTrigger>
      ) : (
        <Box pl={CARET_WIDTH}>
          <VariableLabel name={name} type={type} />
        </Box>
      )}
      {description ? (
        <Box pl={CARET_WIDTH}>
          <Text as="div" size="sm" color="text-mid">
            {description}
            {details ? (
              <Tooltip content={details}>
                <Box
                  as="span"
                  display="inline-block"
                  ml="1"
                  tabIndex={0}
                  aria-label={`More about ${name}`}
                  style={{ verticalAlign: "text-bottom" }}
                >
                  <PiInfo size={14} style={{ display: "block" }} aria-hidden />
                </Box>
              </Tooltip>
            ) : null}
          </Text>
        </Box>
      ) : null}
      <Collapse open={open}>
        <Flex direction="column" gap="1" pl={CARET_WIDTH} pt="1">
          {fields.map((field) => (
            <Variable
              key={field.caption}
              name={field.caption}
              type={field.meta}
              path={`${fieldsPath}.${field.caption}`}
              fieldsAt={fieldsAt}
            />
          ))}
        </Flex>
      </Collapse>
    </Box>
  );
}

const ACTIONS = [
  {
    name: "throw new Error('...')",
    description: "Blocks the action and shows your message",
  },
  {
    name: "addWarning('...')",
    description: "A soft warning the user can acknowledge and override",
  },
];

// The fields listed are the ones autocomplete offers: both read `completions`.
export default function HookReference({
  args,
  completions,
}: {
  args: Record<string, { description: string; details?: string }>;
  completions: AceCompletion[];
}) {
  const fieldsAt: FieldsAt = (path) =>
    completions.filter((completion) => completion.parent === path);
  return (
    <Flex direction="column" gap="4">
      <Flex direction="column" gap="3">
        <Text weight="semibold">Variables</Text>
        {Object.entries(args).map(([name, { description, details }]) => (
          <Variable
            key={name}
            name={name}
            type={fieldsAt(name).length ? "object" : "array"}
            path={name}
            description={description}
            details={details}
            fieldsAt={fieldsAt}
          />
        ))}
      </Flex>
      <Flex direction="column" gap="3">
        <Text weight="semibold">Actions</Text>
        {ACTIONS.map(({ name, description }) => (
          <Variable
            key={name}
            name={name}
            type=""
            path=""
            description={description}
            fieldsAt={() => []}
          />
        ))}
      </Flex>
    </Flex>
  );
}
