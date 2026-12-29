import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import BottomSheet from "./BottomSheet";
import Button from "./Button";
import Heading from "./Heading";
import Text from "./Text";
import TextField from "./TextField";

export default function BottomSheetStories() {
  const [open, setOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);
  return (
    <Flex gap="3">
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title="Leave a note"
        trigger={<Button>Open bottom sheet</Button>}
      >
        <Heading as="h5" size="sm" mb="3">
          Leave a Note
        </Heading>
        <Text as="p" color="text-low" mb="3">
          For phones: the sheet rises with the on-screen keyboard
        </Text>
        <TextField placeholder="Type to bring up the keyboard" />
        <Flex justify="end" gap="2" mt="3">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => setOpen(false)}>Save</Button>
        </Flex>
      </BottomSheet>
      <BottomSheet
        open={leftOpen}
        onOpenChange={setLeftOpen}
        title="Chats"
        side="left"
        trigger={<Button variant="outline">Open left sheet</Button>}
      >
        <Heading as="h5" size="sm" mb="3">
          Chats
        </Heading>
        <Text as="p" color="text-low">
          A list that sits beside the page on a wider screen. Tap the page to
          close it
        </Text>
      </BottomSheet>
    </Flex>
  );
}
