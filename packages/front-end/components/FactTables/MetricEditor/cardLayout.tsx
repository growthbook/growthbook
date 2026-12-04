import { ReactNode } from "react";
import { Box, Separator } from "@radix-ui/themes";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";

// Every row's control is as wide, so the rows line up; a pair, or a small
// field beside other text, takes half of it.
export const FIELD_WIDTH = "240px";
export const HALF_WIDTH = `calc((${FIELD_WIDTH} - var(--space-3)) / 2)`;

// A part of the card under its own heading, as the experiment overview
// splits its card; `divided` rules it off from the part above.
export function CardPart({
  title,
  divided = false,
  children,
}: {
  title: string;
  divided?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {divided ? <Separator size="4" my="2" /> : null}
      <Box pt={divided ? "4" : "1"} pb="2">
        <Heading color="text-high" as="h4" size="sm" mb="1">
          {title}
        </Heading>
        {children}
      </Box>
    </>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text color="text-mid">{children}</Text>;
}
