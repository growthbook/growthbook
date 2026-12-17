import { Box } from "@radix-ui/themes";
import NotificationList from "@/components/Notifications/NotificationList";
import styles from "@/components/Notifications/NotificationsPage.module.scss";
import { useNotificationCenter } from "@/components/Notifications/useNotificationCenter";
import Callout from "@/ui/Callout";

export default function NotificationsPage() {
  const enabled = useNotificationCenter();
  if (!enabled) {
    return <Callout status="info">Notifications are not available.</Callout>;
  }
  return (
    <Box className={styles.page}>
      <NotificationList />
    </Box>
  );
}
