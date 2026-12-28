import { FC } from "react";
import { Box, Flex, Text } from "@radix-ui/themes";

const EmptyState: FC<{
  title: string;
  description: string;
  leftButton: React.ReactNode | null;
  rightButton: React.ReactNode | null;
  image?: string;
}> = ({ title, description, leftButton, rightButton, image }) => {
  return (
    <Box
      p={{ initial: "5", sm: "60px" }}
      pb={{ initial: "6", sm: "70px" }}
      className={`box text-center`}
    >
      <Flex direction="column" align="center" gap="8px">
        <Text
          size="6"
          style={{ fontWeight: 500, color: "var(--color-text-high)" }}
        >
          {title}
        </Text>
        <Text size="3" style={{ color: "var(--color-text-mid)" }}>
          {description}
        </Text>

        {(leftButton || rightButton) && (
          <Flex
            justify="center"
            align="center"
            wrap="wrap"
            gap={{ initial: "3", sm: "5" }}
            pt="4"
          >
            {leftButton}
            {rightButton}
          </Flex>
        )}

        {image && (
          <div className="mt-4">
            <img
              src={image}
              alt={title}
              style={{ width: "100%", maxWidth: "740px", height: "auto" }}
            />
          </div>
        )}
      </Flex>
    </Box>
  );
};

export default EmptyState;
