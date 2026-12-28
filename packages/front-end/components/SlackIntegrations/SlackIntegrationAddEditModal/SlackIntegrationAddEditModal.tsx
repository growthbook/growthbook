import React, { FC, useCallback, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { TagInterface } from "shared/types/tag";
import { isEventWebhookWildcard } from "shared/validators";
import { Box, Flex } from "@radix-ui/themes";
import {
  eventWebHookEventOptions,
  notificationEventNames,
} from "@/components/EventWebHooks/utils";
import {
  SlackIntegrationEditParams,
  SlackIntegrationModalMode,
} from "@/components/SlackIntegrations/slack-integrations-utils";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import TagsInput from "@/components/Tags/TagsInput";
import Field from "@/components/Forms/Field";
import MultiSelectField from "@/ui/MultiSelectField";

type SlackIntegrationAddEditModalProps = {
  projects: {
    id: string;
    name: string;
  }[];
  environments: string[];
  tagOptions: TagInterface[];
  isOpen: boolean;
  onClose: () => void;
  onUpdate: (id: string, data: SlackIntegrationEditParams) => void;
  mode: SlackIntegrationModalMode;
  error: string | null;
};

export const SlackIntegrationAddEditModal: FC<
  SlackIntegrationAddEditModalProps
> = ({
  projects,
  environments,
  tagOptions,
  isOpen,
  mode,
  error,
  onClose,
  onUpdate,
}) => {
  const [ctaEnabled, setCtaEnabled] = useState(false);

  const form = useForm<SlackIntegrationEditParams>({
    defaultValues: mode.data,
  });

  // The caller closes the modal once the update succeeds.
  const handleSubmit = async () => {
    await validatedSubmit(form, (values) => onUpdate(mode.id, values))();
    throw new StopSubmit();
  };

  const handleFormValidation = useCallback(() => {
    const formValues = form.getValues();

    const schema = z.object({
      name: z.string().trim().min(2),
      description: z.string().trim().min(0),
      projects: z.array(z.string()),
      environments: z.array(z.string()),
      events: z.array(
        z
          .string()
          .refine(
            (val) =>
              notificationEventNames.includes(val as never) ||
              isEventWebhookWildcard(val),
          ),
      ),
      tags: z.array(z.string()),
      slackAppId: z.string().trim().min(2),
      slackSigningKey: z.string().trim().min(2),
      slackIncomingWebHook: z
        .string()
        .url()
        .startsWith("https://hooks.slack.com/services/"),
    });

    setCtaEnabled(schema.safeParse(formValues).success);
  }, [form]);

  if (!isOpen) return null;

  const flush = { marginBottom: 0 };
  return (
    <ModalStandard
      trackingEventModalType=""
      header="Edit Slack integration"
      cta="Save"
      close={onClose}
      open={isOpen}
      submit={handleSubmit}
      ctaEnabled={ctaEnabled}
    >
      <Flex direction="column" gap="4">
        {error ? <Callout status="error">{error}</Callout> : null}
        <Text as="p" mb="0">
          Create an app in Slack and add the information here. For help, please{" "}
          <a
            target="_blank"
            rel="noreferrer noopener"
            href="https://docs.growthbook.io/integrations/slack"
          >
            see the documentation
          </a>
          .
        </Text>
        <Field
          containerStyle={flush}
          label="Name"
          placeholder="My Slack integration"
          autoComplete="off"
          required
          {...form.register("name")}
          onChange={(evt) => {
            form.setValue("name", evt.target.value);
            handleFormValidation();
          }}
        />

        <Field
          containerStyle={flush}
          label="Description"
          placeholder="(optional description)"
          autoComplete="off"
          {...form.register("description")}
          onChange={(evt) => {
            form.setValue("description", evt.target.value);
            handleFormValidation();
          }}
        />

        <MultiSelectField
          containerStyle={flush}
          legacyHeight
          label="Event filters"
          helpText="Only receive notifications for matching events."
          value={form.watch("events")}
          options={eventWebHookEventOptions.flatMap(({ options }) =>
            options.map((opt) => ({ label: opt.label, value: opt.value })),
          )}
          onChange={(value: string[]) => {
            form.setValue("events", value);
            handleFormValidation();
          }}
        />

        <Field
          containerStyle={flush}
          label="Slack App ID"
          autoComplete="off"
          helpText="Copy the Slack App ID from the app's Basic Information page"
          required
          {...form.register("slackAppId")}
          onChange={(evt) => {
            form.setValue("slackAppId", evt.target.value);
            handleFormValidation();
          }}
        />

        <Field
          containerStyle={flush}
          label="Slack App Incoming Webhook URL"
          autoComplete="off"
          helpText="Copy the Incoming Webhook URL for your Slack App. This can be found on the Incoming Webhooks page under Features for your Slack app configuration"
          required
          {...form.register("slackIncomingWebHook")}
          onChange={(evt) => {
            form.setValue("slackIncomingWebHook", evt.target.value);
            handleFormValidation();
          }}
        />

        <Field
          containerStyle={flush}
          label="Slack Signing Key"
          autoComplete="off"
          required
          helpText="Copy the signing key from the app's Basic Information page"
          {...form.register("slackSigningKey")}
          onChange={(evt) => {
            form.setValue("slackSigningKey", evt.target.value);
            handleFormValidation();
          }}
        />

        <MultiSelectField
          containerStyle={flush}
          legacyHeight
          label="Environment filters"
          helpText="Only receive notifications for matching environments."
          value={form.watch("environments")}
          options={environments.map((env) => ({
            label: env,
            value: env,
          }))}
          onChange={(value: string[]) => {
            form.setValue("environments", value);
            handleFormValidation();
          }}
        />

        <MultiSelectField
          containerStyle={flush}
          legacyHeight
          label="Project filters"
          helpText="Only receive notifications for matching projects."
          value={form.watch("projects")}
          options={projects.map(({ name, id }) => ({
            label: name,
            value: id,
          }))}
          onChange={(value: string[]) => {
            form.setValue("projects", value);
            handleFormValidation();
          }}
        />

        <Box>
          <label>Tag filters</label>
          <div>
            <TagsInput
              tagOptions={tagOptions}
              value={form.watch("tags")}
              onChange={(selected: string[]) => {
                form.setValue(
                  "tags",
                  selected.map((item) => item),
                );
                handleFormValidation();
              }}
            />
            <small className="text-muted">
              Only receive notifications for matching tags.
            </small>
          </div>
        </Box>
      </Flex>
    </ModalStandard>
  );
};
