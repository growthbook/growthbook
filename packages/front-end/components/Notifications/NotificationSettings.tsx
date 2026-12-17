import { ReactNode, useCallback, useMemo, useState } from "react";
import differenceBy from "lodash/differenceBy";
import isEqual from "lodash/isEqual";
import router from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiEnvelopeSimple, PiSlackLogo } from "react-icons/pi";
import type {
  ChannelId,
  NotificationType,
  PushChannel,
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
  NOTIFICATION_GROUPS,
  type NotificationGroup,
} from "@/components/Notifications/notificationGroups";
import pickerStyles from "@/components/Notifications/PickerRow.module.scss";
import type {
  NotificationSettingsResponse,
  SlackState,
} from "@/components/Notifications/types";
import { entityNoun } from "@/components/ReviewRequests/utils";
import { SLACK_NOTIFICATIONS_SECTION_ID } from "@/components/SlackIntegrations/SlackNotificationsAppSection";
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

type Prefs = { email: boolean; slack: boolean };

type Muted = NotificationSettingsResponse["muted"][number];

type FormState = {
  email: boolean;
  slack: boolean;
  rows: Record<string, Prefs>;
  teams: Record<string, Prefs>;
  muted: Muted[];
};

const mutedKey = ({ type, id }: Muted) => `${type}:${id}`;

const muteTargets = (muted: Muted[], except: Muted[]) =>
  differenceBy(muted, except, mutedKey).map(({ type, id }) => ({ type, id }));

function toPayload(
  state: FormState,
  saved: FormState,
  rows: NotificationGroup[],
  teamIds: string[],
): Required<PutUserNotificationSettingsBody> {
  // Per-row choices are kept while a channel is switched off.
  const channels = (p: Prefs): PushChannel[] => [
    ...(p.email ? (["email"] as const) : []),
    ...(p.slack ? (["slack-dm"] as const) : []),
  ];
  return {
    typeChannels: rows.flatMap((row) =>
      row.types.map((type) => ({
        type,
        channels: channels(state.rows[row.id]),
      })),
    ),
    muted: {
      add: muteTargets(state.muted, saved.muted),
      remove: muteTargets(saved.muted, state.muted),
    },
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
        {["In app", "Email", "Slack"].map((channel) => (
          <TableColumnHeader key={channel} style={CHANNEL_COL}>
            {label(channel)}
          </TableColumnHeader>
        ))}
      </TableRow>
    </TableHeader>
  );
}

// A row's choice for each channel; in app is always on.
function ChannelCells({
  name,
  prefs,
  emailOff,
  slackOff,
  set,
}: {
  name: string;
  prefs: Record<keyof Prefs, boolean | "indeterminate">;
  emailOff: boolean;
  slackOff: boolean;
  set: (key: keyof Prefs) => (value: boolean) => void;
}) {
  return (
    <>
      <Cell value={true} disabled label={`${name} in app`} />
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

  const myTeams = useMemo(
    () => (teams ?? []).filter((t) => t.members?.some((m) => m.id === userId)),
    [teams, userId],
  );
  const teamIds = myTeams.map((t) => t.id);

  const rows = useMemo(() => {
    if (!data) return [];
    const known = new Set(data.types.map((t) => t.type));
    const listed = NOTIFICATION_GROUPS.map((r) => ({
      ...r,
      types: r.types.filter((t) => known.has(t)),
    })).filter((r) => r.types.length > 0);
    const covered = new Set(listed.flatMap((r) => r.types));
    const extra = data.types
      .filter((t) => t.category === "reviews" && !covered.has(t.type))
      .map((t) => ({
        id: t.type,
        section: "reviews" as const,
        name: t.type,
        when: "",
        types: [t.type],
      }));
    return [...listed, ...extra];
  }, [data]);

  const [state, setState] = useState<FormState | null>(null);
  const [saved, setSaved] = useState<FormState | null>(null);
  const [loaded, setLoaded] = useState<SettingsResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const clearSavedMsg = useCallback(() => setSavedMsg(null), []);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);

  const payload = state && saved && toPayload(state, saved, rows, teamIds);
  const dirty =
    !!saved && !isEqual(payload, toPayload(saved, saved, rows, teamIds));

  // Newer data than the form shows, e.g. an item muted from its own page.
  if (data && data !== loaded && !dirty) {
    const defaults = new Map(data.types.map((t) => [t.type, t.defaults]));
    const prefsFor = (type: NotificationType): Prefs => {
      const chosen = data.typeChannels.find((t) => t.type === type);
      const d = defaults.get(type) ?? {};
      return chosen
        ? {
            email: chosen.channels.includes("email"),
            slack: chosen.channels.includes("slack-dm"),
          }
        : { email: !!d.email, slack: !!d["slack-dm"] };
    };
    const teamChannels = (teamId: string) =>
      data.teamAsks.find((t) => t.teamId === teamId)?.channels ?? [];
    const initial: FormState = {
      email: data.channelsEnabled.email,
      slack: data.channelsEnabled["slack-dm"],
      rows: Object.fromEntries(rows.map((r) => [r.id, prefsFor(r.types[0])])),
      teams: Object.fromEntries(
        teamIds.map((id) => [
          id,
          {
            email: teamChannels(id).includes("email"),
            slack: teamChannels(id).includes("slack-dm"),
          },
        ]),
      ),
      muted: data.muted,
    };
    setLoaded(data);
    setState(initial);
    setSaved(initial);
  }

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

  const sections = [
    {
      id: "reviews",
      title: "Reviews",
      heading: "Notify me about",
      all: "All review notifications",
    },
    {
      id: "watched",
      title: "Watched Items",
      heading: "When something I’m watching changes",
      all: "All watched item notifications",
    },
  ].map((s) => ({ ...s, rows: rows.filter((r) => r.section === s.id) }));

  const colState = (
    group: NotificationGroup[],
    key: keyof Prefs,
  ): boolean | "indeterminate" => {
    if (!state) return false;
    const on = group.filter((r) => state.rows[r.id]?.[key]).length;
    return on === 0 ? false : on === group.length ? true : "indeterminate";
  };
  const setColumn = (group: NotificationGroup[], key: keyof Prefs) =>
    update((s) => {
      const v = colState(group, key) !== true;
      const changed = group.map((r) => [r.id, { ...s.rows[r.id], [key]: v }]);
      return { ...s, rows: { ...s.rows, ...Object.fromEntries(changed) } };
    });

  const q = query.trim().toLowerCase();
  const picks = state
    ? features
        .filter(
          (f) =>
            !f.archived &&
            f.id.toLowerCase().includes(q) &&
            !state.muted.some((m) => m.type === "feature" && m.id === f.id),
        )
        .slice(0, 6)
    : [];
  const about = ({ type, id }: Muted) => {
    const project =
      type === "feature" && features.find((f) => f.id === id)?.project;
    const projectName = project && getProjectById(project)?.name;
    return [entityNoun(type), projectName].filter(Boolean).join(" · ");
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

              {sections.map((section) => (
                <NotificationSection key={section.id} title={section.title}>
                  <Box mt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
                    <Table>
                      <ChannelHeader title={section.heading} />
                      <TableBody>
                        <TableRow style={{ background: "var(--gray-2)" }}>
                          <TableCell py="2">
                            <Text weight="semibold">{section.all}</Text>
                          </TableCell>
                          <ChannelCells
                            name={section.all}
                            prefs={{
                              email: colState(section.rows, "email"),
                              slack: colState(section.rows, "slack"),
                            }}
                            emailOff={emailOff}
                            slackOff={slackOff}
                            set={(key) => () => setColumn(section.rows, key)}
                          />
                        </TableRow>
                        {section.rows.map((row) => {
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
                                {row.when && (
                                  <Text as="div" size="sm" color="text-mid">
                                    {row.when}
                                  </Text>
                                )}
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
              ))}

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
                          const p = state.teams[team.id] ?? {
                            email: false,
                            slack: false,
                          };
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

              <NotificationSection title="Muted Items">
                {state.muted.length === 0 ? (
                  <Box
                    px="4"
                    py="4"
                    style={{ borderTop: "1px solid var(--gray-a3)" }}
                  >
                    <Text size="sm" color="text-mid">
                      Nothing is muted
                    </Text>
                  </Box>
                ) : (
                  state.muted.map((m) => (
                    <Flex
                      key={mutedKey(m)}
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
                        <Text truncate>{m.name}</Text>
                        <Text size="sm" color="text-mid" whiteSpace="nowrap">
                          {about(m)}
                        </Text>
                      </Flex>
                      <Button
                        variant="ghost"
                        size="sm"
                        color="gray"
                        onClick={() =>
                          update((s) => ({
                            ...s,
                            muted: s.muted.filter((other) => other !== m),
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
                                  muted: [
                                    ...s.muted,
                                    { type: "feature", id: f.id, name: f.id },
                                  ],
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
