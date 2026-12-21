import { FC } from "react";
import { Flex } from "@radix-ui/themes";
import { SDKConnectionInterface } from "shared/types/sdk-connection";
import Link from "@/ui/Link";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import SDKLanguageLogo from "@/components/Features/SDKConnections/SDKLanguageLogo";

const EnvironmentConnectionsList: FC<{
  connections: SDKConnectionInterface[];
}> = ({ connections }) => (
  <Table variant="list" roundedCorners>
    <TableHeader>
      <TableRow>
        <TableColumnHeader>Name</TableColumnHeader>
        <TableColumnHeader>Language</TableColumnHeader>
      </TableRow>
    </TableHeader>
    <TableBody>
      {connections.map((c) => (
        <TableRow key={c.id} align="start">
          <TableCell>
            <Link href={`/sdks/${c.id}`} target="_blank">
              {c.name}
            </Link>
          </TableCell>
          <TableCell>
            <Flex wrap="wrap" gap="2">
              {c.languages.map((language) => (
                <SDKLanguageLogo
                  key={language}
                  language={language}
                  hideExtra={true}
                />
              ))}
            </Flex>
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

export default EnvironmentConnectionsList;
