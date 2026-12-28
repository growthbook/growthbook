import React, { FC, Fragment, ReactElement, useState } from "react";
import { SegmentInterface } from "shared/types/segment";
import { IdeaInterface } from "shared/types/idea";
import { MetricInterface } from "shared/types/metric";
import { ago } from "shared/dates";
import Link from "@/ui/Link";
import LoadingOverlay from "@/components/LoadingOverlay";
import Button from "@/ui/Button";
import SegmentForm from "@/components/Segments/SegmentForm";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useAuth } from "@/services/auth";
import { hasFileConfig, storeSegmentsInMongo } from "@/services/env";
import { DocLink } from "@/components/DocLink";
import Tooltip from "@/components/Tooltip/Tooltip";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import {
  DropdownMenu,
  DropdownMenuItem,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import ProjectBadges from "@/components/ProjectBadges";
import {
  OfficialCell,
  OfficialColumnHeader,
  hasOfficialItem,
  officialNameCellStyle,
} from "@/components/OfficialBadgeColumn";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { useUser } from "@/services/UserContext";
import Callout from "@/ui/Callout";

const SegmentPage: FC = () => {
  const {
    segments,
    ready,
    getDatasourceById,
    datasources,
    error: segmentsError,
    mutateDefinitions: mutate,
    project,
  } = useDefinitions();

  const permissionsUtil = usePermissionsUtil();
  const { getOwnerDisplay } = useUser();

  const hasCreatePermission = permissionsUtil.canCreateSegment({
    projects: [project],
  });
  let canStoreSegmentsInMongo = false;

  if (!hasFileConfig() || (hasFileConfig() && storeSegmentsInMongo())) {
    canStoreSegmentsInMongo = true;
  }

  const [segmentForm, setSegmentForm] =
    useState<null | Partial<SegmentInterface>>(null);

  const { apiCall } = useAuth();

  if (!segmentsError && !ready) {
    return <LoadingOverlay />;
  }

  const showOfficial = hasOfficialItem(segments);
  const nameCellStyle = showOfficial ? officialNameCellStyle : undefined;

  const getSegmentUsage = (s: SegmentInterface) => {
    return async (): Promise<ReactElement | null> => {
      try {
        const res = await apiCall<{
          status: number;
          ideas?: IdeaInterface[];
          metrics?: MetricInterface[];
          experiments?: { id: string; name: string }[];
          total?: number;
        }>(`/segments/${s.id}/usage`, {
          method: "GET",
        });

        const metricLinks: (ReactElement | string)[] = [];
        const ideaLinks: (ReactElement | string)[] = [];
        const expLinks: (ReactElement | string)[] = [];
        let subtitleText = "This segment is not referenced anywhere else.";
        if (res.total) {
          subtitleText = "This segment is referenced in ";
          const refs: (ReactElement | string)[] = [];
          if (res.metrics && res.metrics.length) {
            refs.push(
              res.metrics.length === 1
                ? "1 metric"
                : res.metrics.length + " metrics",
            );
            res.metrics.forEach((m) => {
              metricLinks.push(<Link href={`/metric/${m.id}`}>{m.name}</Link>);
            });
          }
          if (res.ideas && res.ideas.length) {
            refs.push(
              res.ideas.length === 1 ? "1 idea" : res.ideas.length + " ideas",
            );
            res.ideas.forEach((i) => {
              ideaLinks.push(<Link href={`/idea/${i.id}`}>{i.text}</Link>);
            });
          }
          if (res.experiments && res.experiments.length) {
            refs.push(
              res.experiments.length === 1
                ? "1 experiment"
                : res.experiments.length + " Experiments",
            );
            res.experiments.forEach((e) => {
              expLinks.push(<Link href={`/experiment/${e.id}`}>{e.name}</Link>);
            });
          }
          subtitleText += refs.join(" and ");

          return (
            <div>
              <p>{subtitleText}</p>
              {res.total > 0 && (
                <>
                  <div
                    className="row mx-2 mb-2 mt-1 py-2"
                    style={{ fontSize: "0.8rem", border: "1px solid #eee" }}
                  >
                    {metricLinks.length > 0 && (
                      <div className="col-6 text-smaller text-left">
                        Metrics:{" "}
                        <ul className="mb-0 pl-3">
                          {metricLinks.map((l, i) => {
                            return (
                              <Fragment key={i}>
                                <li className="">{l}</li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                    {expLinks.length > 0 && (
                      <div className="col-6 text-smaller text-left">
                        Experiments:{" "}
                        <ul className="mb-0 pl-3">
                          {expLinks.map((l, i) => {
                            return (
                              <Fragment key={i}>
                                <li className="">{l}</li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                    {ideaLinks.length > 0 && (
                      <div className="col-6 text-smaller text-left">
                        Ideas:{" "}
                        <ul className="mb-0 pl-3">
                          {ideaLinks.map((l, i) => {
                            return (
                              <Fragment key={i}>
                                <li className="">{l}</li>
                              </Fragment>
                            );
                          })}
                        </ul>
                      </div>
                    )}
                  </div>
                  <p className="mb-0">
                    Deleting this segment will remove these references
                  </p>
                </>
              )}
              <p>This action cannot be undone.</p>
            </div>
          );
        }
      } catch (e) {
        console.error(e);
        return (
          <Callout status="error">
            An error occurred getting the segment usage
          </Callout>
        );
      }
      return null;
    };
  };

  const hasValidDataSources = !!datasources.filter(
    (d) => d.properties?.segments,
  )[0];

  if (!hasValidDataSources) {
    return (
      <div className="container-fluid pagecontents">
        <div className="row mb-3">
          <div className="col d-flex">
            <h1>Segments</h1>
          </div>
        </div>
        <Callout status="info">
          Segments are only available if you connect GrowthBook to a compatible
          data source (Snowflake, Redshift, BigQuery, ClickHouse, Athena,
          Postgres, MySQL, MS SQL, Presto, Databricks, or Mixpanel). Support for
          other data sources like Google Analytics is coming soon.
        </Callout>
      </div>
    );
  }

  return (
    <div className="container-fluid pagecontents">
      {segmentForm && (
        <SegmentForm close={() => setSegmentForm(null)} current={segmentForm} />
      )}
      <div className="row mb-3" style={{ alignItems: "center" }}>
        <div className="col-auto d-flex">
          <h1>Segments</h1>
        </div>
        <div style={{ flex: 1 }}></div>
        {hasCreatePermission && canStoreSegmentsInMongo && (
          <div className="col-auto">
            <Button
              onClick={() => {
                setSegmentForm({});
              }}
            >
              Add Segment
            </Button>
          </div>
        )}
      </div>
      {segmentsError && (
        <Callout status="error">
          There was an error loading the list of segments
        </Callout>
      )}
      {segments.length > 0 && (
        <div className="row mb-4">
          <div className="col-12">
            <p>
              Segments define important groups of users - for example,
              &quot;annual subscribers&quot; or &quot;left-handed people from
              France.&quot;
            </p>
            <Table
              variant="list"
              stickyHeader
              roundedCorners
              scrollX
              stickyLastColumn
            >
              <TableHeader>
                <TableRow>
                  {showOfficial ? <OfficialColumnHeader /> : null}
                  <TableColumnHeader style={nameCellStyle}>
                    Name
                  </TableColumnHeader>
                  <TableColumnHeader>Owner</TableColumnHeader>
                  <TableColumnHeader>Projects</TableColumnHeader>
                  <TableColumnHeader className="d-none d-sm-table-cell">
                    Data Source
                  </TableColumnHeader>
                  <TableColumnHeader className="d-none d-md-table-cell">
                    Identifier Type
                  </TableColumnHeader>
                  <TableColumnHeader>Date Updated</TableColumnHeader>
                  <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {segments.map((s) => {
                  const datasource = getDatasourceById(s.datasource);
                  const userIdType = datasource?.properties?.userIds
                    ? s.userIdType || "user_id"
                    : "";
                  return (
                    <TableRow key={s.id} align="start">
                      {showOfficial ? (
                        <OfficialCell type="Segment" managedBy={s.managedBy} />
                      ) : null}
                      <TableCell style={nameCellStyle}>
                        {s.name}{" "}
                        {s.description ? (
                          <Tooltip body={s.description} />
                        ) : null}
                      </TableCell>
                      <TableCell>{getOwnerDisplay(s.owner)}</TableCell>
                      <TableCell>
                        {s && (s.projects || []).length > 0 ? (
                          <ProjectBadges
                            resourceType="segment"
                            projectIds={s.projects}
                          />
                        ) : (
                          <ProjectBadges resourceType="segment" />
                        )}
                      </TableCell>
                      <TableCell className="d-none d-sm-table-cell">
                        {datasource && (
                          <>
                            <Link href={`/datasources/${datasource.id}`}>
                              {datasource.name}
                            </Link>{" "}
                            {datasource.description ? (
                              <Tooltip body={datasource.description} />
                            ) : null}
                          </>
                        )}
                      </TableCell>
                      <TableCell className="d-none d-md-table-cell">
                        <span
                          className="badge badge-secondary mr-1"
                          key={`${s.id}-${userIdType}`}
                        >
                          {userIdType}
                        </span>
                      </TableCell>
                      <TableCell>
                        {s.managedBy !== "config" ? (
                          <>{ago(s.dateUpdated)}</>
                        ) : (
                          <>-</>
                        )}
                      </TableCell>
                      <TableCell
                        justify="end"
                        style={{ width: ROW_MENU_COLUMN_WIDTH }}
                      >
                        <DropdownMenu
                          trigger={
                            <RowMenuTrigger label={`Actions for ${s.name}`} />
                          }
                          menuPlacement="end"
                          variant="soft"
                        >
                          {/* Segments have no page of their own, so View Details opens the form read-only */}
                          <DropdownMenuItem onClick={() => setSegmentForm(s)}>
                            {permissionsUtil.canUpdateSegment(s, {}) &&
                            !s.managedBy
                              ? "Edit"
                              : "View Details"}
                          </DropdownMenuItem>
                          {permissionsUtil.canDeleteSegment(s) &&
                          canStoreSegmentsInMongo &&
                          // if the segment has a managedBy value, it can't be deleted in the UI
                          !s.managedBy ? (
                            <DropdownMenuItem
                              color="red"
                              confirmation={{
                                confirmationTitle: `Delete ${s.name}`,
                                cta: "Delete",
                                getConfirmationContent: getSegmentUsage(s),
                                submit: async () => {
                                  await apiCall<{
                                    status: number;
                                    message?: string;
                                  }>(`/segments/${s.id}`, {
                                    method: "DELETE",
                                    body: JSON.stringify({ id: s.id }),
                                  });
                                  await mutate({});
                                },
                              }}
                            >
                              Delete
                            </DropdownMenuItem>
                          ) : null}
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
      {segments.length === 0 && !hasFileConfig() && (
        <Callout status="info">
          You don&apos;t have any segments defined yet.{" "}
          {hasCreatePermission &&
            "Click the button above to create your first one."}
        </Callout>
      )}
      {segments.length === 0 && hasFileConfig() && storeSegmentsInMongo() && (
        <Callout status="info">
          You don&apos;t have any segments defined yet. You can add them to your{" "}
          <code>config.yml</code> file and remove the{" "}
          <code>STORE_SEGMENTS_IN_MONGO</code> environment variable
          {hasCreatePermission &&
            " or click the button above to create your first one"}
          .{" "}
          <DocLink useRadix={false} docSection="config_yml">
            View Documentation
          </DocLink>
        </Callout>
      )}
      {segments.length === 0 && hasFileConfig() && !storeSegmentsInMongo() && (
        <Callout status="info">
          It looks like you have a <code>config.yml</code> file. Segments
          defined there will show up on this page. If you would like to store
          and access segments in MongoDB instead, please add the{" "}
          <code>STORE_SEGMENTS_IN_MONGO</code> environment variable.{" "}
          <DocLink useRadix={false} docSection="config_yml">
            View Documentation
          </DocLink>
        </Callout>
      )}
    </div>
  );
};

export default SegmentPage;
