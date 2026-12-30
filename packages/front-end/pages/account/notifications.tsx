import { useState } from "react";
import { Box } from "@radix-ui/themes";
import useURLHash from "@/hooks/useURLHash";
import NotificationInbox from "@/components/Notifications/NotificationInbox";
import NotificationSettings from "@/components/Notifications/NotificationSettings";
import styles from "@/components/Notifications/NotificationsPage.module.scss";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import Callout from "@/ui/Callout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/Tabs";

const TABS = ["inbox", "settings"] as const;

export default function NotificationsPage() {
  const enabled = useNotificationCenter();
  const [tab, setTab] = useURLHash(TABS);
  // Settings load on first visit, then stay, with any unsaved choices.
  const [settingsSeen, setSettingsSeen] = useState(false);
  if (tab === "settings" && !settingsSeen) setSettingsSeen(true);

  if (!enabled) {
    return <Callout status="info">Notifications are not available.</Callout>;
  }

  return (
    <Box className={styles.page}>
      <ListPageTitle size="lg" mb="3">
        Notifications
      </ListPageTitle>
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as (typeof TABS)[number])}
      >
        <TabsList narrowSize="sm">
          <TabsTrigger value="inbox">Inbox</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <Box pt="4">
          <TabsContent value="inbox">
            <NotificationInbox />
          </TabsContent>
          <TabsContent
            value="settings"
            forceMount={settingsSeen || undefined}
            style={tab === "settings" ? undefined : { display: "none" }}
          >
            <NotificationSettings />
          </TabsContent>
        </Box>
      </Tabs>
    </Box>
  );
}
