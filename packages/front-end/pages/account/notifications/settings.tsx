import { Box } from "@radix-ui/themes";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import PageHead from "@/components/Layout/PageHead";
import NotificationSettings from "@/components/Notifications/NotificationSettings";
import styles from "@/components/Notifications/NotificationsPage.module.scss";
import {
  NOTIFICATIONS_PATH,
  useNotificationCenter,
} from "@/components/Notifications/useNotificationCenter";
import Callout from "@/ui/Callout";

export default function NotificationSettingsPage() {
  const enabled = useNotificationCenter();
  if (!enabled) {
    return <Callout status="info">Notifications are not available.</Callout>;
  }
  return (
    <Box className={styles.page}>
      <PageHead
        breadcrumb={[
          { display: "Notifications", href: NOTIFICATIONS_PATH },
          { display: "Settings" },
        ]}
      />
      <ListPageTitle size="lg" mb="3">
        Notification Settings
      </ListPageTitle>
      <NotificationSettings />
    </Box>
  );
}
