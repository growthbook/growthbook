import { FC, useState, MouseEvent } from "react";
import { Flex } from "@radix-ui/themes";
import { PiCheckBold } from "react-icons/pi";
import { DecisionCriteriaData } from "shared/types/experiment";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Badge from "@/ui/Badge";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";

interface DecisionCriteriaTableProps {
  defaultCriteriaId: string;
  setDefaultCriteriaId: (id: string) => void;
  decisionCriterias: DecisionCriteriaData[];
  onViewEditClick: (criteria: DecisionCriteriaData) => void;
  onDeleteClick: (criteria: DecisionCriteriaData) => void;
  isEditable: (criteria: DecisionCriteriaData) => boolean;
}

const DecisionCriteriaTable: FC<DecisionCriteriaTableProps> = ({
  defaultCriteriaId,
  setDefaultCriteriaId,
  decisionCriterias,
  onViewEditClick,
  onDeleteClick,
  isEditable,
}) => {
  const [dropdownOpen, setDropdownOpen] = useState("");
  // Prevent dropdown clicks from triggering row click
  const handleDropdownClick = (
    e: MouseEvent,
    criteria: DecisionCriteriaData,
  ) => {
    e.stopPropagation();
    if (dropdownOpen !== criteria.id) {
      setDropdownOpen(criteria.id);
    }
  };

  return (
    <Table variant="list" roundedCorners scrollX stickyLastColumn>
      <TableHeader>
        <TableRow>
          <TableColumnHeader justify="center" style={{ width: 110 }}>
            Org default
          </TableColumnHeader>
          <TableColumnHeader style={{ minWidth: 220 }}>Name</TableColumnHeader>
          <TableColumnHeader justify="center" style={{ width: 70 }}>
            Rules
          </TableColumnHeader>
          <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
        </TableRow>
      </TableHeader>
      <TableBody>
        {decisionCriterias.map((criteria) => (
          <TableRow
            key={criteria.id}
            className="hover-highlight"
            onClick={() => onViewEditClick(criteria)}
            style={{ cursor: "pointer" }}
          >
            <TableCell justify="center">
              {defaultCriteriaId === criteria.id && (
                <PiCheckBold
                  color="var(--accent-9)"
                  aria-label="Organization default"
                />
              )}
            </TableCell>
            <TableCell>
              <Flex direction="column" gap="1">
                <Flex align="center" gap="2" wrap="wrap">
                  <Text weight="semibold">{criteria.name}</Text>
                  {isEditable(criteria) && (
                    <Badge label="Custom" color="violet" variant="soft" />
                  )}
                </Flex>
                {criteria.description && (
                  <Text color="text-mid" size="sm">
                    {criteria.description}
                  </Text>
                )}
              </Flex>
            </TableCell>
            <TableCell justify="center">{criteria.rules.length}</TableCell>
            <TableCell
              justify="end"
              onClick={(e) => handleDropdownClick(e, criteria)}
            >
              <DropdownMenu
                trigger={
                  <RowMenuTrigger label={`Actions for ${criteria.name}`} />
                }
                menuPlacement="end"
                variant="soft"
                open={dropdownOpen === criteria.id}
                onOpenChange={(o) => {
                  setDropdownOpen(o ? criteria.id : "");
                }}
              >
                <DropdownMenuItem
                  onClick={() => {
                    onViewEditClick(criteria);
                    setDropdownOpen("");
                  }}
                >
                  {isEditable(criteria) ? "View/Edit" : "View"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    setDefaultCriteriaId(criteria.id);
                    setDropdownOpen("");
                  }}
                  disabled={defaultCriteriaId === criteria.id}
                >
                  Set as organization default
                </DropdownMenuItem>

                {isEditable(criteria) && (
                  <>
                    <DropdownMenuSeparator />

                    <DropdownMenuItem
                      color="red"
                      onClick={() => {
                        onDeleteClick(criteria);
                        setDropdownOpen("");
                      }}
                      disabled={defaultCriteriaId === criteria.id}
                    >
                      Delete
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenu>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

export default DecisionCriteriaTable;
