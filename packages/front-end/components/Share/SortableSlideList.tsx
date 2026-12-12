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
import { Box, Flex } from "@radix-ui/themes";
import { RiDraggable } from "react-icons/ri";
import { PiCaretDown, PiCaretUp } from "react-icons/pi";
import { PresentationSlide } from "shared/types/presentation";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import useSortableItem from "@/hooks/useSortableItem";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import Text from "@/ui/Text";

function SlideRow({
  slides,
  setSlides,
  index,
  name,
}: {
  slides: PresentationSlide[];
  setSlides: (slides: PresentationSlide[]) => void;
  index: number;
  name: string;
}) {
  const slide = slides[index];
  const { setNodeRef, style, isDragging, handle } = useSortableItem(slide.id);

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
        aria-label={`Drag to reorder ${name}`}
        style={{
          cursor: "grab",
          display: "flex",
          color: "var(--color-text-low)",
        }}
      >
        <RiDraggable size={16} />
      </Box>
      <Box flexGrow="1" minWidth="0">
        <Text>{name}</Text>
      </Box>
      <DropdownMenu
        trigger={<RowMenuTrigger label={`Actions for ${name}`} />}
        menuPlacement="end"
        variant="soft"
      >
        <DropdownMenuItem
          disabled={index === 0}
          onClick={() => setSlides(arrayMove(slides, index, index - 1))}
        >
          <PiCaretUp /> Move up
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={index === slides.length - 1}
          onClick={() => setSlides(arrayMove(slides, index, index + 1))}
        >
          <PiCaretDown /> Move down
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          color="red"
          onClick={() => setSlides(slides.filter((_, i) => i !== index))}
        >
          Remove
        </DropdownMenuItem>
      </DropdownMenu>
    </Flex>
  );
}

// The presentation's experiments, in slide order: drag or use the menu to
// reorder.
export default function SortableSlideList({
  slides,
  setSlides,
  names,
}: {
  slides: PresentationSlide[];
  setSlides: (slides: PresentationSlide[]) => void;
  names: Map<string, ExperimentInterfaceStringDates>;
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
        const oldIndex = slides.findIndex((s) => s.id === active.id);
        const newIndex = slides.findIndex((s) => s.id === over.id);
        if (oldIndex === -1 || newIndex === -1) return;
        setSlides(arrayMove(slides, oldIndex, newIndex));
      }}
    >
      <SortableContext
        items={slides.map((s) => s.id)}
        strategy={verticalListSortingStrategy}
      >
        <Flex direction="column" gap="2">
          {slides.map((s, i) => (
            <SlideRow
              key={s.id}
              slides={slides}
              setSlides={setSlides}
              index={i}
              name={names.get(s.id)?.name ?? s.id}
            />
          ))}
        </Flex>
      </SortableContext>
    </DndContext>
  );
}
