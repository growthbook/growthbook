import { FC } from "react";
import ReferencesList from "@/components/References/ReferencesList";

type FeatureRef = { id: string; name?: string; project?: string };
type ExperimentRef = {
  id: string;
  name?: string;
  project?: string;
  projects?: string[];
};
type SavedGroupRef = { id: string; groupName?: string; projects?: string[] };

const AttributeReferencesList: FC<{
  features?: FeatureRef[];
  experiments?: ExperimentRef[];
  conditionGroups?: SavedGroupRef[];
}> = ({ features = [], experiments = [], conditionGroups = [] }) => (
  <ReferencesList
    sections={[
      {
        title: "Features",
        resourceType: "feature",
        items: features.map((f) => ({
          id: f.id,
          label: f.name ?? f.id,
          href: `/features/${f.id}`,
          projectIds: f.project ? [f.project] : undefined,
        })),
      },
      {
        title: "Experiments",
        resourceType: "experiment",
        items: experiments.map((e) => ({
          id: e.id,
          label: e.name ?? e.id,
          href: `/experiment/${e.id}`,
          projectIds: e.project
            ? [e.project]
            : e.projects?.length
              ? e.projects
              : undefined,
        })),
      },
      {
        title: "Condition Groups",
        resourceType: "saved group",
        items: conditionGroups.map((g) => ({
          id: g.id,
          label: g.groupName ?? g.id,
          href: `/saved-groups/${g.id}`,
          projectIds: g.projects?.length ? g.projects : undefined,
        })),
      },
    ]}
  />
);

export default AttributeReferencesList;
