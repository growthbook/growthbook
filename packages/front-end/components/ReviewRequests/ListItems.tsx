import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import styles from "./ChangeCards.module.scss";

const PAGE = 200;

// A run of items, its first few, then more a page at a time.
function ListGroup({
  items,
  status,
  first,
}: {
  items: string[];
  status: "new" | "removed" | null;
  first: number;
}) {
  const [limit, setLimit] = useState(first);
  const hidden = items.length - limit;
  const word =
    status === "new" ? "added" : status === "removed" ? "removed" : "unchanged";
  return (
    <>
      {items.slice(0, limit).map((v, i) => (
        <TableRow key={`${word}:${i}`} data-no-hover>
          <TableCell>
            {status ? (
              <Flex align="center" justify="between" gap="2">
                <span>{v}</span>
                <Badge
                  size="xs"
                  radius="small"
                  label={status === "new" ? "New" : "Removed"}
                  color={status === "new" ? "green" : "red"}
                />
              </Flex>
            ) : (
              v
            )}
          </TableCell>
        </TableRow>
      ))}
      {hidden > 0 && (
        <TableRow data-no-hover>
          <TableCell>
            <Link onClick={() => setLimit(limit + PAGE)}>
              {`+ ${hidden.toLocaleString()} more ${word}`}
            </Link>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// One list: what goes and what comes, each marked, then a few that stay.
export default function ListItems({
  label,
  added,
  removed,
  kept,
}: {
  label?: string;
  added: string[];
  removed: string[];
  kept: string[];
}) {
  return (
    <Table
      variant="list"
      size="sm"
      stickyHeader={false}
      className={styles.listTable}
    >
      {label && (
        <TableHeader>
          <TableRow>
            <TableColumnHeader>{label}</TableColumnHeader>
          </TableRow>
        </TableHeader>
      )}
      <TableBody>
        <ListGroup items={removed} status="removed" first={20} />
        <ListGroup items={added} status="new" first={20} />
        <ListGroup items={kept} status={null} first={3} />
        {!added.length && !removed.length && !kept.length && (
          <TableRow data-no-hover>
            <TableCell>
              <Text color="text-low">No items</Text>
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}
