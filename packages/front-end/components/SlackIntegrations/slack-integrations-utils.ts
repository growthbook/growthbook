import { EventNameOrWildcard } from "shared/validators";

export type SlackIntegrationEditParams = {
  name: string;
  description: string;
  projects: string[];
  environments: string[];
  events: EventNameOrWildcard[];
  tags: string[];
  slackAppId: string;
  slackSigningKey: string;
  slackIncomingWebHook: string;
};

export type SlackIntegrationModalMode = {
  mode: "edit";
  id: string;
  data: SlackIntegrationEditParams;
};
