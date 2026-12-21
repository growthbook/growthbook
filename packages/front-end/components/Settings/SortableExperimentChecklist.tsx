import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { ChecklistTask } from "shared/types/experimentLaunchChecklist";
import { Box, Flex } from "@radix-ui/themes";
import { RiDraggable } from "react-icons/ri";
import { PiCaretDown, PiCaretUp } from "react-icons/pi";
import useSortableItem from "@/hooks/useSortableItem";
import Checkbox from "@/ui/Checkbox";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Link from "@/ui/Link";
import Text from "@/ui/Text";

function ChecklistTaskRow({
  tasks,
  setTasks,
  index,
}: {
  tasks: ChecklistTask[];
  setTasks: (tasks: ChecklistTask[]) => void;
  index: number;
}) {
  const item = tasks[index];
  const { setNodeRef, style, isDragging, handle } = useSortableItem(item.task);

  return (
    <Flex
      ref={setNodeRef}
      align="center"
      gap="3"
      px="3"
      py="2"
      style={{
        border: "1px solid var(--gray-a5)",
        borderRadius: "var(--radius-3)",
        opacity: isDragging ? 0.5 : undefined,
        background: "var(--color-panel-solid)",
        ...style,
      }}
    >
      <Box
        {...handle}
        style={{
          cursor: "grab",
          display: "flex",
          color: "var(--color-text-low)",
        }}
      >
        <RiDraggable size={16} />
      </Box>
      <Box flexGrow="1" minWidth="0">
        {item.url ? (
          <Link href={item.url} external>
            {item.task}
          </Link>
        ) : (
          <Text>{item.task}</Text>
        )}
      </Box>
      <Checkbox
        label="Block start"
        size="sm"
        labelSize="sm"
        weight="regular"
        checkboxTooltip="Can't be bypassed when starting an experiment"
        value={!!item.blockStart}
        setValue={(blockStart) =>
          setTasks(
            tasks.map((t, i) => (i === index ? { ...t, blockStart } : t)),
          )
        }
      />
      <DropdownMenu
        trigger={<RowMenuTrigger label={`Actions for ${item.task}`} />}
        menuPlacement="end"
        variant="soft"
      >
        <DropdownMenuItem
          disabled={index === 0}
          onClick={() => setTasks(arrayMove(tasks, index, index - 1))}
        >
          <PiCaretUp /> Move up
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={index === tasks.length - 1}
          onClick={() => setTasks(arrayMove(tasks, index, index + 1))}
        >
          <PiCaretDown /> Move down
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          color="red"
          onClick={() => setTasks(tasks.filter((_, i) => i !== index))}
        >
          Remove
        </DropdownMenuItem>
      </DropdownMenu>
    </Flex>
  );
}

export default function SortableExperimentChecklist({
  experimentLaunchChecklist: tasks,
  setExperimentLaunchChecklist: setTasks,
}: {
  experimentLaunchChecklist: ChecklistTask[];
  setExperimentLaunchChecklist: (checklist: ChecklistTask[]) => void;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (!over || active.id === over.id) return;
        const oldIndex = tasks.findIndex((t) => t.task === active.id);
        const newIndex = tasks.findIndex((t) => t.task === over.id);
        if (oldIndex === -1 || newIndex === -1) return;
        setTasks(arrayMove(tasks, oldIndex, newIndex));
      }}
    >
      <SortableContext
        items={tasks.map((t) => t.task)}
        strategy={verticalListSortingStrategy}
      >
        <Flex direction="column" gap="2">
          {tasks.map((t, i) => (
            <ChecklistTaskRow
              key={t.task}
              tasks={tasks}
              setTasks={setTasks}
              index={i}
            />
          ))}
        </Flex>
      </SortableContext>
    </DndContext>
  );
}
