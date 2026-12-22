import { ReactNode, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiWarningFill, PiWarningOctagonFill } from "react-icons/pi";
import { InfoTip } from "@/components/Experiment/TabbedPage/SetupFieldRow";
import type { AceCompletion } from "@/components/Forms/CodeTextArea";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Heading from "@/ui/Heading";
import ScrollArea from "@/ui/ScrollArea";
import Text from "@/ui/Text";
import styles from "./CustomHookModal.module.scss";

type FieldsAt = (path: string) => AceCompletion[];

const CARET_WIDTH = "calc(1em + var(--space-1))";

function VariableLabel({ name, type }: { name: string; type: string }) {
  return (
    <Flex align="baseline" gap="2" minWidth="0" className={styles.variableName}>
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
  icon,
  fieldsAt,
}: {
  name: string;
  type: string;
  path: string;
  description?: string;
  details?: string;
  // Sits where a caret would.
  icon?: ReactNode;
  fieldsAt: FieldsAt;
}) {
  const [open, setOpen] = useState(false);
  // The info icon stays on the line of the last word.
  const lastWordAt = (description?.lastIndexOf(" ") ?? -1) + 1;
  const ownFields = fieldsAt(path);
  const fieldsPath = ownFields.length ? path : `${path}[]`;
  const fields = ownFields.length ? ownFields : fieldsAt(fieldsPath);

  return (
    <Box>
      {fields.length ? (
        <CollapseTrigger open={open} onOpenChange={setOpen} caret="start" flush>
          <VariableLabel name={name} type={type} />
        </CollapseTrigger>
      ) : icon ? (
        <Flex align="center" gap="1">
          {icon}
          <VariableLabel name={name} type={type} />
        </Flex>
      ) : (
        <Box pl={CARET_WIDTH}>
          <VariableLabel name={name} type={type} />
        </Box>
      )}
      {description ? (
        <Box pl={CARET_WIDTH}>
          <Text as="div" size="sm" color="text-mid">
            {details ? (
              <>
                {description.slice(0, lastWordAt)}
                <span className={styles.keepWithIcon}>
                  {description.slice(lastWordAt)} <InfoTip content={details} />
                </span>
              </>
            ) : (
              description
            )}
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
    icon: <PiWarningOctagonFill size="1em" color="var(--red-9)" aria-hidden />,
    description: "Blocks the save",
    details:
      "The person saving sees your message and cannot continue. Use it for rules that must always hold",
  },
  {
    name: "addWarning('...')",
    icon: <PiWarningFill size="1em" color="var(--amber-9)" aria-hidden />,
    description: "Warns the user, who can still save",
    details:
      "Use it for changes that are risky but sometimes right. The app shows your message with a Save anyway button; a REST API client resends with ignoreWarnings: true",
  },
];

const typeOfSample = (json: string) =>
  Array.isArray(JSON.parse(json)) ? "array" : "object";

// The fields listed are the ones autocomplete offers: both read `completions`.
export default function HookReference({
  args,
  completions,
  unavailableArgs,
}: {
  args: Record<
    string,
    { description: string; details?: string; testValue: string }
  >;
  completions: AceCompletion[];
  unavailableArgs: string[];
}) {
  const fieldsAt: FieldsAt = (path) =>
    completions.filter((completion) => completion.parent === path);
  return (
    <Flex direction="column" flexGrow="1" minHeight="0">
      <ScrollArea className={styles.fill}>
        <Flex direction="column" gap="2" p="2">
          <Heading as="h4" size="xs" mb="0">
            Variables
          </Heading>
          {Object.entries(args).map(
            ([name, { description, details, testValue }]) => (
              <Variable
                key={name}
                name={name}
                type={typeOfSample(testValue)}
                path={name}
                description={
                  unavailableArgs.includes(name)
                    ? "Requires the Custom Hooks permission for all Projects"
                    : description
                }
                details={unavailableArgs.includes(name) ? undefined : details}
                fieldsAt={fieldsAt}
              />
            ),
          )}
        </Flex>
      </ScrollArea>
      <Flex
        direction="column"
        gap="2"
        p="2"
        flexShrink="0"
        className={styles.referenceActions}
      >
        <Heading as="h4" size="xs" mb="0">
          Actions
        </Heading>
        {ACTIONS.map(({ name, description, details, icon }) => (
          <Variable
            key={name}
            name={name}
            type=""
            path=""
            description={description}
            details={details}
            icon={icon}
            fieldsAt={() => []}
          />
        ))}
      </Flex>
    </Flex>
  );
}
