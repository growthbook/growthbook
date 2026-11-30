import { ReactNode, useEffect, useMemo, useState } from "react";
import router from "next/router";
import { Box, Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiEnvelopeSimple, PiSlackLogo } from "react-icons/pi";
import type {
  ChannelId,
  MutedTarget,
  NotificationType,
  PushChannel,
  PutUserNotificationSettingsBody,
} from "shared/validators";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import LoadingSpinner from "@/components/LoadingSpinner";
import TempMessage from "@/components/TempMessage";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import HeaderLabel from "@/components/Notifications/TableHeaderLabel";
import pickerStyles from "@/components/Notifications/PickerRow.module.scss";
import type {
  NotificationSettingsResponse,
  SlackState,
} from "@/components/Notifications/types";
import { SLACK_NOTIFICATIONS_SECTION_ID } from "@/components/SlackIntegrations/SlackNotificationsAppSection";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Button from "@/ui/Button";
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

// Why an installed workspace has no Slack user for this person.
type SettingsResponse = Omit<NotificationSettingsResponse, "slack"> & {
  slack: SlackState & {
    reason?: "no-slack-user" | "unverified-email" | "lookup-failed";
  };
};

type RowDef = {
  id: string;
  name: string;
  when: string;
  types: NotificationType[];
};

const ROWS: RowDef[] = [
  {
    id: "requested",
    name: "Review requested",
    when: "Someone asks you to review",
    types: ["reviews.requested"],
  },
  {
    id: "verdict",
    name: "Approved or changes requested",
    when: "On a draft you wrote",
    types: ["reviews.verdict", "reviews.retracted"],
  },
  {
    id: "commented",
    name: "Comments",
    when: "On a draft you wrote or review",
    types: ["reviews.commented"],
  },
  {
    id: "mentions",
    name: "Mentions",
    when: "Someone @mentions you",
    types: ["mentions.created"],
  },
  {
    id: "closed",
    name: "Published or discarded",
    when: "A draft you reviewed is closed",
    types: ["reviews.published", "reviews.discarded", "reviews.recalled"],
  },
];

type Prefs = { email: boolean; slack: boolean };

type FormState = {
  email: boolean;
  slack: boolean;
  rows: Record<string, Prefs>;
  teams: Record<string, Prefs>;
  muted: string[];
};

function toPayload(
  state: FormState,
  rows: RowDef[],
  teamIds: string[],
  otherMuted: MutedTarget[],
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

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Frame mb="0" px="0" py="0">
      <Box px="4" pt="3" pb="1">
        <Heading as="h2" size="sm" weight="semibold">
          {title}
        </Heading>
      </Box>
      {children}
    </Frame>
  );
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

export default function NotificationSettingsPage() {
  const enabled = useNotificationCenter();
  const { email, userId, teams } = useUser();
  const canManageIntegrations = usePermissionsUtil().canManageIntegrations();
  const { apiCall } = useAuth();
  const { getProjectById } = useDefinitions();
  const { data, error, mutate } = useApi<SettingsResponse>(
    "/notifications/settings",
    { shouldRun: () => enabled, autoRevalidate: false },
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
    const listed = ROWS.map((r) => ({
      ...r,
      types: r.types.filter((t) => known.has(t)),
    })).filter((r) => r.types.length > 0);
    const covered = new Set(listed.flatMap((r) => r.types));
    const extra = data.types
      .filter((t) => t.category === "reviews" && !covered.has(t.type))
      .map((t) => ({ id: t.type, name: t.type, when: "", types: [t.type] }));
    return [...listed, ...extra];
  }, [data]);

  const otherMuted = useMemo(
    () => (data?.muted ?? []).filter((m) => m.type !== "feature"),
    [data],
  );

  const [state, setState] = useState<FormState | null>(null);
  const [baseline, setBaseline] = useState("");
  const [saveMsg, setSaveMsg] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    if (!data || state) return;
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
      muted: data.muted.flatMap((m) => (m.type === "feature" ? [m.id] : [])),
    };
    setState(initial);
    setBaseline(JSON.stringify(toPayload(initial, rows, teamIds, otherMuted)));
  }, [data, state, rows, teamIds, otherMuted]);

  if (!enabled) {
    return (
      <Box p="4" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Callout status="info">Notifications are not available.</Callout>
      </Box>
    );
  }

  const payload = state ? toPayload(state, rows, teamIds, otherMuted) : null;
  const dirty = !!payload && JSON.stringify(payload) !== baseline;

  const channelAvailable = (id: ChannelId) =>
    !!data?.channels.find((c) => c.id === id)?.available;
  const emailAvailable = channelAvailable("email");
  const slackState = data?.slack.slack ?? "not-installed";
  const slackLinked = slackState === "linked" && channelAvailable("slack-dm");

  const update = (fn: (s: FormState) => FormState) => {
    setSaveMsg(false);
    setState((s) => (s ? fn(s) : s));
  };

  const emailOff = !state?.email || !emailAvailable;
  const slackOff = !state?.slack || !slackLinked;

  const colState = (key: keyof Prefs): boolean | "indeterminate" => {
    if (!state) return false;
    const on = rows.filter((r) => state.rows[r.id]?.[key]).length;
    return on === 0 ? false : on === rows.length ? true : "indeterminate";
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
      <Box px="4" pt="5" pb="5" style={{ maxWidth: 800, margin: "0 auto" }}>
        <Flex direction="column" gap="4">
          <Heading as="h1" size="lg">
            Notifications
          </Heading>
          {error ? (
            <Callout status="error">{error.message}</Callout>
          ) : !data || !state ? (
            <LoadingSpinner />
          ) : (
            <>
              <Section title="Channels">
                <ChannelRow
                  icon={<PiEnvelopeSimple size={16} />}
                  name="Email"
                  sub={
                    emailAvailable ? (email ?? "") : "Email is not configured"
                  }
                  right={
                    <Switch
                      value={state.email && emailAvailable}
                      disabled={!emailAvailable}
                      onChange={(v) => update((s) => ({ ...s, email: v }))}
                    />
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
              </Section>

              <Section title="Reviews">
                <Box mt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableColumnHeader>
                          <HeaderLabel>Notify me about</HeaderLabel>
                        </TableColumnHeader>
                        <TableColumnHeader style={CHANNEL_COL}>
                          <HeaderLabel>In app</HeaderLabel>
                        </TableColumnHeader>
                        <TableColumnHeader style={CHANNEL_COL}>
                          <HeaderLabel>Email</HeaderLabel>
                        </TableColumnHeader>
                        <TableColumnHeader style={CHANNEL_COL}>
                          <HeaderLabel>Slack</HeaderLabel>
                        </TableColumnHeader>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow style={{ background: "var(--gray-2)" }}>
                        <TableCell py="2">
                          <Text weight="semibold">
                            All review notifications
                          </Text>
                        </TableCell>
                        <Cell value={true} disabled label="All in app" />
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
                      {rows.map((row) => {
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
                            <Cell
                              value={true}
                              disabled
                              label={`${row.name} in app`}
                            />
                            <Cell
                              value={!emailOff && p.email}
                              disabled={emailOff}
                              setValue={set("email")}
                              label={`${row.name} by email`}
                            />
                            <Cell
                              value={!slackOff && p.slack}
                              disabled={slackOff}
                              setValue={set("slack")}
                              label={`${row.name} in Slack`}
                            />
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </Box>
              </Section>

              <Section title="Team Review Requests">
                <Box mt="2" style={{ borderTop: "1px solid var(--gray-a4)" }}>
                  {myTeams.length === 0 ? (
                    <Box px="4" py="4">
                      <Text size="sm" color="text-mid">
                        You are not on any teams
                      </Text>
                    </Box>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableColumnHeader>
                            <HeaderLabel>
                              Requests sent to a team you are on
                            </HeaderLabel>
                          </TableColumnHeader>
                          <TableColumnHeader style={CHANNEL_COL}>
                            <HeaderLabel>In app</HeaderLabel>
                          </TableColumnHeader>
                          <TableColumnHeader style={CHANNEL_COL}>
                            <HeaderLabel>Email</HeaderLabel>
                          </TableColumnHeader>
                          <TableColumnHeader style={CHANNEL_COL}>
                            <HeaderLabel>Slack</HeaderLabel>
                          </TableColumnHeader>
                        </TableRow>
                      </TableHeader>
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
                              <Cell
                                value={true}
                                disabled
                                label={`${team.name} in app`}
                              />
                              <Cell
                                value={!emailOff && p.email}
                                disabled={emailOff}
                                setValue={set("email")}
                                label={`${team.name} by email`}
                              />
                              <Cell
                                value={!slackOff && p.slack}
                                disabled={slackOff}
                                setValue={set("slack")}
                                label={`${team.name} in Slack`}
                              />
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </Box>
              </Section>

              <Section title="Muted Feature Flags">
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
                        <Text mono>{id}</Text>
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
                      p="1"
                      style={{
                        position: "absolute",
                        top: 48,
                        left: 16,
                        width: 280,
                        zIndex: 5,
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
                            <Text mono size="sm">
                              {f.id}
                            </Text>
                          </button>
                        </Box>
                      ))}
                    </Box>
                  )}
                </Box>
              </Section>
            </>
          )}
        </Flex>
      </Box>
      <Box
        px="4"
        style={{
          position: "sticky",
          bottom: 0,
          height: 70,
          zIndex: 840,
          background: "var(--color-background)",
          borderTop: "1px solid var(--gray-a5)",
        }}
      >
        <Flex
          align="center"
          gap="3"
          height="100%"
          style={{ maxWidth: 800, margin: "0 auto" }}
        >
          <Flex flexGrow="1" align="center">
            {submitError && (
              <HelperText status="error">{submitError}</HelperText>
            )}
            {saveMsg && (
              <TempMessage close={() => setSaveMsg(false)}>
                Settings saved
              </TempMessage>
            )}
          </Flex>
          <Button
            disabled={!dirty}
            setError={setSubmitError}
            onClick={async () => {
              if (!payload) return;
              setSubmitError(null);
              await apiCall("/notifications/settings", {
                method: "PUT",
                body: JSON.stringify(payload),
              });
              setBaseline(JSON.stringify(payload));
              setSaveMsg(true);
              await mutate();
            }}
          >
            Save all
          </Button>
        </Flex>
      </Box>
    </>
  );
}
