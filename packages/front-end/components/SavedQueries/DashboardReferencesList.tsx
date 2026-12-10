import { FC } from "react";
import { DashboardInterface } from "shared/enterprise";
import ReferencesList from "@/components/References/ReferencesList";

const DashboardReferencesList: FC<{ dashboards: DashboardInterface[] }> = ({
  dashboards = [],
}) => (
  <ReferencesList
    sections={[
      {
        title: "Dashboards",
        items: dashboards.map((d) => ({
          id: d.id,
          label: d.title,
          href: d.experimentId
            ? `/experiment/${d.experimentId}#dashboards/${d.id}`
            : `/product-analytics/dashboards/${d.id}`,
        })),
      },
    ]}
  />
);

export default DashboardReferencesList;
