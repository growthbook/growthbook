import { ReactElement, useMemo } from "react";
import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import { ago, datetime } from "shared/dates";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import useApi from "@/hooks/useApi";
import { useExperiments } from "@/hooks/useExperiments";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import { useDefinitions } from "@/services/DefinitionsContext";
import HomeCard, { type Loadable } from "./HomeCard";
import ItemSummary from "./ItemSummary";
import { ITEM_TYPES } from "./itemTypes";
import {
  HistoryEvent,
  RECENT_ITEMS_MAX,
  RecentItem,
  recentItems,
  soleProject,
} from "./recentItems";
import styles from "./Home.module.scss";

// Spans all Projects: it's the user's own recent edits.
function useJumpBackIn(): Loadable<RecentItem[]> {
  const { getMetricById, getFactMetricById, getSavedGroupById } =
    useDefinitions();
  const history = useApi<{ events: HistoryEvent[] }>("/user/history");
  // The same all-Projects SWR keys as Needs Attention. Archived experiments
  // count: you may have just archived the one you want to get back to.
  const experiments = useExperiments("", true);
  const featureMeta = useFeatureMetaInfo();

  const items = useMemo(() => {
    if (!history.data) return null;
    const experimentsById = experiments.experimentsMap;
    const featuresById = new Map(featureMeta.features.map((f) => [f.id, f]));
    return recentItems(history.data.events, {
      experiment: (id) => {
        const e = experimentsById.get(id);
        return e && { name: e.name, projectId: e.project ?? "" };
      },
      feature: (id) => {
        const f = featuresById.get(id);
        return f && { name: f.id, projectId: f.project ?? "" };
      },
      metric: (id) => {
        const m = getMetricById(id) ?? getFactMetricById(id);
        return m
          ? { name: m.name, projectId: soleProject(m.projects) }
          : undefined;
      },
      savedGroup: (id) => {
        const g = getSavedGroupById(id);
        return g
          ? { name: g.groupName, projectId: soleProject(g.projects) }
          : undefined;
      },
    });
  }, [
    history.data,
    experiments.experimentsMap,
    featureMeta.features,
    getMetricById,
    getFactMetricById,
    getSavedGroupById,
  ]);

  if (history.error || experiments.error || featureMeta.error) {
    return {
      status: "error",
      retry: () => {
        history.mutate();
        experiments.mutateExperiments();
        featureMeta.mutate();
      },
    };
  }
  if (experiments.loading || featureMeta.loading || !items) {
    return { status: "loading" };
  }
  return { status: "ready", data: items };
}

export default function JumpBackIn(): ReactElement {
  const state = useJumpBackIn();
  return (
    <HomeCard
      title="Jump Back In"
      skeletonRows={RECENT_ITEMS_MAX}
      state={state}
    >
      {(items) =>
        items.length ? (
          <Box className={styles.rows}>
            {items.map((item) => (
              <RecentRow key={item.key} item={item} />
            ))}
          </Box>
        ) : (
          <Flex justify="center" p="5">
            <Text color="text-mid">Items you edit will show up here.</Text>
          </Flex>
        )
      }
    </HomeCard>
  );
}

function RecentRow({ item }: { item: RecentItem }): ReactElement {
  const { getProjectById } = useDefinitions();
  const { label, Icon, mono } = ITEM_TYPES[item.type];
  const projectName = item.projectId
    ? (getProjectById(item.projectId)?.name ?? "")
    : "";

  return (
    <ItemSummary
      type={item.type}
      name={item.name}
      // The summary carries the full Project name and the exact time, so the
      // row needs no tooltip of its own.
      meta={[projectName, `Last activity ${datetime(new Date(item.at))}`]
        .filter(Boolean)
        .join(" · ")}
    >
      <Link
        href={item.href}
        color="inherit"
        underline="none"
        className={clsx(styles.row, styles.recentRow)}
      >
        <Icon role="img" aria-label={label} className={styles.typeIcon} />
        <Flex direction="column" minWidth="0">
          <Text weight="medium" color="text-high" mono={mono} truncate>
            {item.name}
          </Text>
          {projectName ? (
            <Text size="sm" color="text-mid" truncate>
              {projectName}
            </Text>
          ) : null}
        </Flex>
        <Text size="sm" color="text-mid" whiteSpace="nowrap">
          {ago(new Date(item.at))}
        </Text>
      </Link>
    </ItemSummary>
  );
}
