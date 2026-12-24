import Text from "@/ui/Text";

export default function TableHeaderLabel({ children }: { children: string }) {
  return (
    <Text size="sm" weight="medium" color="text-mid">
      {children}
    </Text>
  );
}
