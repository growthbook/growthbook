import Text from "@/ui/Text";

// A column heading in the Reviews list and the notification settings tables.
export default function TableHeaderLabel({ children }: { children: string }) {
  return (
    <Text size="sm" weight="medium" color="text-mid">
      {children}
    </Text>
  );
}
