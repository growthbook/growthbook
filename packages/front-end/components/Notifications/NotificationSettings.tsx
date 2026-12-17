import { ReactNode, useCallback, useMemo, useState } from "react";
import isEqual from "lodash/isEqual";
import router from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiEnvelopeSimple, PiSlackLogo } from "react-icons/pi";
import type {
  ChannelId,
  MutedTarget,
  PutUserNotificationSettingsBody,
} from "shared/validators";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import { docUrl } from "@/components/DocLink";
import LoadingSpinner from "@/components/LoadingSpinner";
import SavedToast from "@/components/StagedEdits/SavedToast";
import StagedEditsBar from "@/components/StagedEdits/StagedEditsBar";
import NotificationSection from "@/components/Notifications/NotificationSection";
import {
  NOTIFICATION_CHOICES,
  type NotificationChoice,
} from "@/components/Notifications/notificationGroups";
import pickerStyles from "@/components/Notifications/PickerRow.module.scss";
import type {
  NotificationSettingsResponse,
  SlackState,
} from "@/components/Notifications/types";
import { SLACK_NOTIFICATIONS_SECTION_ID } from "@/components/SlackIntegrations/SlackNotificationsAppSection";
import { useRefreshNotifications } from "@/components/Notifications/useRefreshNotifications";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Switch from "@/ui/Switch";
import HelperText from "@/ui/HelperText";
import { TextField } from "@/ui/TextField";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

type SettingsResponse = Omit<NotificationSettingsResponse, "slack"> & {
  slack: SlackState & {
    reason?: "no-slack-user" | "unverified-email" | "lookup-failed";
  };
};

type Prefs = { inbox: boolean; email: boolean; slack: boolean };

const NO_TEAM_CHOICE: Prefs = { inbox: true, email: false, slack: false };

const toPrefs = (channels: ChannelId[]): Prefs => ({
  inbox: channels.includes("in-app"),
  email: channels.includes("email"),
  slack: channels.includes("slack-dm"),
});

type FormState = {
  email: boolean;
  slack: boolean;
  rows: Record<string, Prefs>;
  teams: Record<string, Prefs>;
  muted: string[];
};

function toPayload(
  state: FormState,
  teamIds: string[],
  otherMuted: MutedTarget[],
): Required<PutUserNotificationSettingsBody> {
  // Per-row choices are kept while a channel is switched off.
  const channels = (p: Prefs): ChannelId[] => [
    ...(p.inbox ? (["in-app"] as const) : []),
    ...(p.email ? (["email"] as const) : []),
    ...(p.slack ? (["slack-dm"] as const) : []),
  ];
  return {
    typeChannels: NOTIFICATION_CHOICES.flatMap((row) =>
      row.kinds.map((kind) => ({
        ...kind,
        channels: channels(state.rows[row.id]),
      })),
    ),
    // This page mutes Feature Flags; other muted entities are kept as they are.
    muted: [
      ...otherMuted,
      ...state.muted.map((id) => ({ type: "feature" as const, id })),
    ],
    teamAsks: teamIds.map((teamId) => ({
      teamId,
      channels: channels(state.teams[teamId]),
    })),
    channelsEnabled: { email: state.email, "slack-dm": state.slack },
  };
}

function ChannelRow({
  icon,
  name,
  sub,
  right,
}: {
  icon: ReactNode;
  name: string;
  sub: string;
  right: ReactNode;
}) {
  return (
    <Flex
      align="center"
      gap="3"
      px="4"
      py="3"
      style={{ borderTop: "1px solid var(--gray-a3)" }}
    >
      <Flex
        align="center"
        justify="center"
        style={{
          width: 32,
          height: 32,
          borderRadius: 6,
          background: "var(--gray-3)",
          color: "var(--gray-11)",
          flex: "none",
        }}
      >
        {icon}
      </Flex>
      <Box flexGrow="1" minWidth="0">
        <Text as="div" weight="medium">
          {name}
        </Text>
        <Text as="div" size="sm" color="text-mid">
          {sub}
        </Text>
      </Box>
      {right}
    </Flex>
  );
}

const CHANNEL_COL = { width: 96, textAlign: "center" as const };

function Cell({
  value,
  disabled,
  setValue,
  label,
}: {
  value: boolean | "indeterminate";
  disabled?: boolean;
  setValue?: (v: boolean) => void;
  label: string;
}) {
  return (
    <TableCell py="2" style={{ ...CHANNEL_COL, verticalAlign: "middle" }}>
      <Flex justify="center">
        <Checkbox
          label={<VisuallyHidden>{label}</VisuallyHidden>}
          value={value}
          disabled={disabled}
          setValue={setValue ?? (() => undefined)}
        />
      </Flex>
    </TableCell>
  );
}

function ChannelHeader({ title }: { title: string }) {
  const label = (text: string) => (
    <Text size="sm" weight="medium" color="text-mid">
      {text}
    </Text>
  );
  return (
    <TableHeader>
      <TableRow>
        <TableColumnHeader>{label(title)}</TableColumnHeader>
        {["Inbox", "Email", "Slack"].map((channel) => (
          <TableColumnHeader key={channel} style={CHANNEL_COL}>
            {label(channel)}
          </TableColumnHeader>
        ))}
      </TableRow>
    </TableHeader>
  );
}

function ChannelCells({
  name,
  prefs,
  emailOff,
  slackOff,
  set,
}: {
  name: string;
  prefs: Prefs;
  emailOff: boolean;
  slackOff: boolean;
  set: (key: keyof Prefs) => (value: boolean) => void;
}) {
  return (
    <>
      <Cell
        value={prefs.inbox}
        setValue={set("inbox")}
        label={`${name} in your inbox`}
      />
      <Cell
        value={!emailOff && prefs.email}
        disabled={emailOff}
        setValue={set("email")}
        label={`${name} by email`}
      />
      <Cell
        value={!slackOff && prefs.slack}
        disabled={slackOff}
        setValue={set("slack")}
        label={`${name} in Slack`}
      />
    </>
  );
}

export default function NotificationSettings() {
  const { email, userId, teams } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const canManageIntegrations = permissionsUtil.canManageIntegrations();
  const canManageOrgSettings = permissionsUtil.canManageOrgSettings();
  const { apiCall } = useAuth();
  const { getProjectById } = useDefinitions();
  const { data, error, mutate } = useApi<SettingsResponse>(
    "/notifications/settings",
    { autoRevalidate: false },
  );
  const { features } = useFeatureMetaInfo();
  const refreshNotifications = useRefreshNotifications();

  const myTeams = useMemo(
    () => (teams ?? []).filter((t) => t.members?.some((m) => m.id === userId)),
    [teams, userId],
  );
  const teamIds = myTeams.map((t) => t.id);

  const otherMuted = useMemo(
    () => (data?.muted ?? []).filter((m) => m.type !== "feature"),
    [data],
  );

  const [state, setState] = useState<FormState | null>(null);
  const [saved, setSaved] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const clearSavedMsg = useCallback(() => setSavedMsg(null), []);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);

  if (data && !state) {
    const defaults = new Map(data.types.map((t) => [t.type, t.defaults]));
    const prefsFor = ({ kinds: [{ type, priority }] }: NotificationChoice) => {
      const chosen = data.typeChannels.find(
        (t) => t.type === type && t.priority === priority,
      );
      if (chosen) return toPrefs(chosen.channels);
      const d = defaults.get(type) ?? {};
      return {
        inbox: priority === "important",
        email: !!d.email,
        slack: !!d["slack-dm"],
      };
    };
    const initial: FormState = {
      email: data.channelsEnabled.email,
      slack: data.channelsEnabled["slack-dm"],
      rows: Object.fromEntries(
        NOTIFICATION_CHOICES.map((r) => [r.id, prefsFor(r)]),
      ),
      teams: Object.fromEntries(
        teamIds.map((id) => {
          const chosen = data.teamAsks.find((t) => t.teamId === id);
          return [id, chosen ? toPrefs(chosen.channels) : NO_TEAM_CHOICE];
        }),
      ),
      muted: data.muted.flatMap((m) => (m.type === "feature" ? [m.id] : [])),
    };
    setState(initial);
    setSaved(initial);
  }

  const payload = state ? toPayload(state, teamIds, otherMuted) : null;
  const dirty =
    !!saved && !isEqual(payload, toPayload(saved, teamIds, otherMuted));

  const save = async () => {
    if (!payload) return;
    setSubmitError(null);
    setSaving(true);
    try {
      await apiCall("/notifications/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      setSaved(state);
      setSavedMsg("Settings saved");
      void mutate();
      void refreshNotifications();
    } catch (e) {
      setSubmitError(
        e instanceof Error ? e.message : "The settings weren't saved.",
      );
    } finally {
      setSaving(false);
    }
  };

  const channelAvailable = (id: ChannelId) =>
    !!data?.channels.find((c) => c.id === id)?.available;
  const emailAvailable = channelAvailable("email");
  const slackState = data?.slack.slack ?? "not-installed";
  const slackLinked = slackState === "linked" && channelAvailable("slack-dm");

  const update = (fn: (s: FormState) => FormState) =>
    setState((s) => (s ? fn(s) : s));

  const emailOff = !state?.email || !emailAvailable;
  const slackOff = !state?.slack || !slackLinked;

  const colState = (key: keyof Prefs): boolean | "indeterminate" => {
    if (!state) return false;
    const on = NOTIFICATION_CHOICES.filter((r) => state.rows[r.id][key]).length;
    return on === 0
      ? false
      : on === NOTIFICATION_CHOICES.length
        ? true
        : "indeterminate";
  };
  const setColumn = (key: keyof Prefs) =>
    update((s) => {
      const v = colState(key) !== true;
      return {
        ...s,
        rows: Object.fromEntries(
          Object.entries(s.rows).map(([id, p]) => [id, { ...p, [key]: v }]),
        ),
      };
    });

  const q = query.trim().toLowerCase();
  const picks = state
    ? features
        .filter(
          (f) =>
            !f.archived &&
            f.id.toLowerCase().includes(q) &&
            !state.muted.includes(f.id),
        )
        .slice(0, 6)
    : [];
  const projectName = (id: string) => {
    const project = features.find((f) => f.id === id)?.project;
    return project ? (getProjectById(project)?.name ?? "") : "";
  };

  const slackSub = data?.slack.slackHandle
    ? `Direct messages as @${data.slack.slackHandle} · GrowthBook Notifications`
    : `Direct messages${data?.slack.workspaceName ? ` in ${data.slack.workspaceName}` : ""} · GrowthBook Notifications`;

  return (
    <>
      <Box pb="5">
        <Flex direction="column" gap="4">
          {error ? (
            <Callout status="error">{error.message}</Callout>
          ) : !data || !state ? (
            <LoadingSpinner />
          ) : (
            <>
              <NotificationSection title="Channels">
                <ChannelRow
                  icon={<PiEnvelopeSimple size={16} />}
                  name="Email"
                  sub={
                    emailAvailable
                      ? (email ?? "")
                      : data.email === "not-configured"
                        ? "Your GrowthBook server isn't set up to send email"
                        : data.email === "unverified"
                          ? `${email ?? "Your GrowthBook email"} isn't verified`
                          : "Turned off for your organization"
                  }
                  right={
                    emailAvailable ? (
                      <Switch
                        value={state.email}
                        onChange={(v) => update((s) => ({ ...s, email: v }))}
                      />
                    ) : data.email === "not-configured" ? (
                      canManageOrgSettings ? (
                        <LinkButton
                          href={docUrl("config_email")}
                          external
                          variant="outline"
                        >
                          Set up
                        </LinkButton>
                      ) : (
                        <Badge label="Ask an admin" color="amber" />
                      )
                    ) : data.email === "unverified" ? (
                      <Badge label="Not verified" color="gray" />
                    ) : null
                  }
                />
                {slackState === "linked" ? (
                  <ChannelRow
                    icon={<PiSlackLogo size={16} />}
                    name="Slack"
                    sub={slackSub}
                    right={
                      <Switch
                        value={state.slack && slackLinked}
                        disabled={!slackLinked}
                        onChange={(v) => update((s) => ({ ...s, slack: v }))}
                      />
                    }
                  />
                ) : slackState === "unlinked" ? (
                  <ChannelRow
                    icon={<PiSlackLogo size={16} />}
                    name="Slack"
                    sub={
                      data.slack.reason === "unverified-email"
                        ? "Verify your GrowthBook email to get Slack direct messages"
                        : data.slack.reason === "lookup-failed"
                          ? "Couldn't reach Slack. Try again later."
                          : `${email ?? "Your GrowthBook email"} doesn't match a Slack account${data.slack.workspaceName ? ` in ${data.slack.workspaceName}` : " in your workspace"}`
                    }
                    right={<Badge label="Not linked" color="gray" />}
                  />
                ) : (
                  <ChannelRow
                    icon={<PiSlackLogo size={16} />}
                    name="Slack"
                    sub="GrowthBook Notifications is not installed in your workspace"
                    right={
                      canManageIntegrations ? (
                        <Button
                          variant="outline"
                          onClick={() =>
                            router.push(
                              `/integrations/slack#${SLACK_NOTIFICATIONS_SECTION_ID}`,
                            )
                          }
                        >
                          Install
                        </Button>
                      ) : (
                        <Badge label="Ask an admin" color="amber" />
                      )
                    }
                  />
                )}
              </NotificationSection>

              <NotificationSection title="Reviews">
                <Box px="4">
                  <Text as="div" size="sm" color="text-mid">
                    Inbox includes the bell. Updates you leave out are still
                    under Updates and All.
                  </Text>
                </Box>
                <Box mt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
                  <Table>
                    <ChannelHeader title="Notify me about" />
                    <TableBody>
                      <TableRow style={{ background: "var(--gray-2)" }}>
                        <TableCell py="2">
                          <Text weight="semibold">
                            All review notifications
                          </Text>
                        </TableCell>
                        <Cell
                          value={colState("inbox")}
                          setValue={() => setColumn("inbox")}
                          label="All in your inbox"
                        />
                        <Cell
                          value={emailOff ? false : colState("email")}
                          disabled={emailOff}
                          setValue={() => setColumn("email")}
                          label="All email"
                        />
                        <Cell
                          value={slackOff ? false : colState("slack")}
                          disabled={slackOff}
                          setValue={() => setColumn("slack")}
                          label="All Slack"
                        />
                      </TableRow>
                      {NOTIFICATION_CHOICES.map((row) => {
                        const p = state.rows[row.id];
                        const set = (key: keyof Prefs) => (v: boolean) =>
                          update((s) => ({
                            ...s,
                            rows: {
                              ...s.rows,
                              [row.id]: { ...s.rows[row.id], [key]: v },
                            },
                          }));
                        return (
                          <TableRow key={row.id}>
                            <TableCell py="2">
                              <Text as="div">{row.name}</Text>
                              <Text as="div" size="sm" color="text-mid">
                                {row.when}
                              </Text>
                            </TableCell>
                            <ChannelCells
                              name={row.name}
                              prefs={p}
                              emailOff={emailOff}
                              slackOff={slackOff}
                              set={set}
                            />
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </Box>
              </NotificationSection>

              <NotificationSection title="Team Review Requests">
                <Box mt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
                  {myTeams.length === 0 ? (
                    <Box px="4" py="4">
                      <Text size="sm" color="text-mid">
                        You are not on any teams
                      </Text>
                    </Box>
                  ) : (
                    <Table>
                      <ChannelHeader title="Requests sent to a team you are on" />
                      <TableBody>
                        {myTeams.map((team) => {
                          const p = state.teams[team.id] ?? NO_TEAM_CHOICE;
                          const set = (key: keyof Prefs) => (v: boolean) =>
                            update((s) => ({
                              ...s,
                              teams: {
                                ...s.teams,
                                [team.id]: { ...p, [key]: v },
                              },
                            }));
                          return (
                            <TableRow key={team.id}>
                              <TableCell py="2">
                                <Flex align="center" gap="2">
                                  <Flex
                                    align="center"
                                    justify="center"
                                    style={{
                                      width: 20,
                                      height: 20,
                                      borderRadius: 4,
                                      background: "var(--violet-3)",
                                      color: "var(--violet-11)",
                                      fontSize: 11,
                                      fontWeight: 600,
                                    }}
                                  >
                                    {team.name.charAt(0)}
                                  </Flex>
                                  <Text>
                                    {team.name}{" "}
                                    <Text size="sm" color="text-mid">
                                      · {team.members?.length ?? 0} members
                                    </Text>
                                  </Text>
                                </Flex>
                              </TableCell>
                              <ChannelCells
                                name={team.name}
                                prefs={p}
                                emailOff={emailOff}
                                slackOff={slackOff}
                                set={set}
                              />
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </Box>
              </NotificationSection>

              <NotificationSection title="Muted Feature Flags">
                {state.muted.length === 0 ? (
                  <Box
                    px="4"
                    py="4"
                    style={{ borderTop: "1px solid var(--gray-a3)" }}
                  >
                    <Text size="sm" color="text-mid">
                      No muted Feature Flags
                    </Text>
                  </Box>
                ) : (
                  state.muted.map((id) => (
                    <Flex
                      key={id}
                      align="center"
                      justify="between"
                      gap="3"
                      px="4"
                      style={{
                        height: 48,
                        borderTop: "1px solid var(--gray-a3)",
                      }}
                    >
                      <Flex align="baseline" gap="2" minWidth="0">
                        <Text>{id}</Text>
                        <Text size="sm" color="text-mid">
                          {projectName(id)}
                        </Text>
                      </Flex>
                      <Button
                        variant="ghost"
                        size="sm"
                        color="gray"
                        onClick={() =>
                          update((s) => ({
                            ...s,
                            muted: s.muted.filter((m) => m !== id),
                          }))
                        }
                      >
                        Unmute
                      </Button>
                    </Flex>
                  ))
                )}
                <Box
                  px="4"
                  pt="2"
                  pb="3"
                  style={{ position: "relative" }}
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setPicking(false);
                    }
                  }}
                >
                  <Box style={{ width: 280, maxWidth: "100%" }}>
                    <TextField
                      value={query}
                      placeholder="Mute a Feature Flag…"
                      aria-label="Search Feature Flags to mute"
                      autoComplete="off"
                      onChange={(e) => setQuery(e.target.value)}
                      onFocus={() => setPicking(true)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setPicking(false);
                      }}
                    />
                  </Box>
                  {picking && picks.length > 0 && (
                    <Box
                      style={{
                        position: "absolute",
                        top: 48,
                        left: 16,
                        width: 280,
                        zIndex: 5,
                        // Lets the last pick scroll clear of the save bar.
                        paddingBottom: "var(--bottom-bar-clearance, 0px)",
                      }}
                    >
                      <Box
                        p="1"
                        style={{
                          background: "var(--color-panel-solid)",
                          borderRadius: 6,
                          boxShadow:
                            "0 0 0 1px var(--gray-a4), 0 8px 24px rgba(0,0,0,.12)",
                        }}
                      >
                        {picks.map((f) => (
                          <Box key={f.id} asChild px="2" py="1">
                            <button
                              type="button"
                              className={pickerStyles.row}
                              // Keeps the field's focus on a mouse click.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => {
                                update((s) => ({
                                  ...s,
                                  muted: [...s.muted, f.id],
                                }));
                                setQuery("");
                                setPicking(false);
                              }}
                            >
                              <Text>{f.id}</Text>
                            </button>
                          </Box>
                        ))}
                      </Box>
                    </Box>
                  )}
                </Box>
              </NotificationSection>
            </>
          )}
        </Flex>
      </Box>
      {dirty && (
        <StagedEditsBar
          pinned="centered"
          changes={<Text weight="medium">Unsaved changes</Text>}
          notes={
            submitError && <HelperText status="error">{submitError}</HelperText>
          }
          saving={saving}
          onDiscard={() => {
            setSubmitError(null);
            setState(saved);
          }}
          onSave={save}
        />
      )}
      <SavedToast message={savedMsg} covered={dirty} onDone={clearSavedMsg} />
    </>
  );
}
