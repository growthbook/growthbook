import { Theme } from "@radix-ui/themes";
import { FC, PropsWithChildren } from "react";
import { useAppearanceUITheme } from "@/services/AppearanceUIThemeProvider";

interface RadixThemeProps extends PropsWithChildren {
  flip?: boolean;
  hasBackground?: boolean;
}

export const RadixTheme: FC<RadixThemeProps> = ({
  children,
  flip,
  hasBackground,
}) => {
  const { theme } = useAppearanceUITheme();
  const computedTheme = flip ? (theme === "dark" ? "light" : "dark") : theme;

  return (
    <Theme
      accentColor="violet"
      panelBackground="solid"
      hasBackground={hasBackground}
      {...(flip ? { appearance: computedTheme } : {})}
    >
      {children}
    </Theme>
  );
};
