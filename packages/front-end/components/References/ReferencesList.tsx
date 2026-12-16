import { FC, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import ProjectBadges from "@/components/ProjectBadges";
import Pagination from "@/ui/Pagination";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";

const PER_PAGE = 20;

export type ReferenceItem = {
  id: string;
  label: string;
  href?: string;
  projectIds?: string[];
};

export type ReferenceSection = {
  title: string;
  // Without one, the section has no Projects column.
  resourceType?: React.ComponentProps<typeof ProjectBadges>["resourceType"];
  items: ReferenceItem[];
};

function CountBadge({ count }: { count: number }) {
  return <Badge label={String(count)} color="violet" ml="1" radius="full" />;
}

const ReferencesTable: FC<ReferenceSection> = ({ resourceType, items }) => {
  const [page, setPage] = useState(1);
  const start = (page - 1) * PER_PAGE;
  const pageItems = items.slice(start, start + PER_PAGE);

  return (
    <Flex direction="column" gap="3">
      <Table variant="list" roundedCorners>
        <TableHeader>
          <TableRow>
            <TableColumnHeader>Name</TableColumnHeader>
            {resourceType ? (
              <TableColumnHeader>Projects</TableColumnHeader>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {pageItems.map((item) => (
            <TableRow key={item.id} align="start">
              <TableCell style={{ overflowWrap: "anywhere" }}>
                {item.href ? (
                  <Link href={item.href} target="_blank">
                    {item.label}
                  </Link>
                ) : (
                  <Text>{item.label}</Text>
                )}
              </TableCell>
              {resourceType ? (
                <TableCell>
                  <ProjectBadges
                    resourceType={resourceType}
                    projectIds={item.projectIds}
                    skipMargin
                  />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {items.length > PER_PAGE && (
        <Pagination
          numItemsTotal={items.length}
          perPage={PER_PAGE}
          currentPage={page}
          onPageChange={setPage}
        />
      )}
    </Flex>
  );
};

// One tab per non-empty section, each a paginated list table; a lone section
// gets a heading instead of a single tab.
const ReferencesList: FC<{ sections: ReferenceSection[] }> = ({ sections }) => {
  const nonEmpty = sections.filter((s) => s.items.length > 0);
  if (!nonEmpty.length) return null;

  if (nonEmpty.length === 1) {
    const [section] = nonEmpty;
    return (
      <Box>
        <Heading as="h3" size="sm" mb="2">
          {section.title}
          <CountBadge count={section.items.length} />
        </Heading>
        <ReferencesTable {...section} />
      </Box>
    );
  }

  return (
    <Tabs defaultValue={nonEmpty[0].title}>
      <TabsList>
        {nonEmpty.map((s) => (
          <TabsTrigger key={s.title} value={s.title}>
            {s.title}
            <CountBadge count={s.items.length} />
          </TabsTrigger>
        ))}
      </TabsList>
      {nonEmpty.map((s) => (
        <TabsContent key={s.title} value={s.title}>
          <Box pt="3">
            <ReferencesTable {...s} />
          </Box>
        </TabsContent>
      ))}
    </Tabs>
  );
};

export default ReferencesList;
