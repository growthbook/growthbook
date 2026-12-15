import { FC } from "react";
import ReferencesList from "@/components/References/ReferencesList";

const FeatureReferencesList: FC<{
  features?: string[];
  experiments?: Array<{ id: string; name: string }>;
}> = ({ features = [], experiments = [] }) => (
  <ReferencesList
    sections={[
      {
        title: "Dependent Features",
        items: features.map((id) => ({
          id,
          label: id,
          href: `/features/${id}`,
        })),
      },
      {
        title: "Dependent Experiments",
        items: experiments.map((e) => ({
          id: e.id,
          label: e.name ?? e.id,
          href: `/experiment/${e.id}`,
        })),
      },
    ]}
  />
);

export default FeatureReferencesList;
