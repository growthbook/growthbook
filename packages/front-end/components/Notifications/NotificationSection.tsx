import { ReactNode } from "react";
import Frame from "@/ui/Frame";
import { GroupHeader } from "./inboxParts";

export default function NotificationSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Frame mb="0" px="0" py="0" flushOnPhone>
      <GroupHeader title={title} />
      {children}
    </Frame>
  );
}
