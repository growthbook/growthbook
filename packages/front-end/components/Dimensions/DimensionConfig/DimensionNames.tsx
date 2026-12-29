import { Fragment } from "react";
import Text from "@/ui/Text";

export default function DimensionNames({
  names,
  size,
  inOrder = false,
}: {
  names: string[];
  size?: "sm" | "md";
  inOrder?: boolean;
}) {
  const lastSeparator = inOrder ? ", then " : " and ";
  const separator = inOrder ? ", then " : ", ";
  return (
    <>
      {names.map((name, i) => (
        <Fragment key={i}>
          {i > 0 && (i === names.length - 1 ? lastSeparator : separator)}
          <Text size={size} weight="semibold">
            {name}
          </Text>
        </Fragment>
      ))}
    </>
  );
}
