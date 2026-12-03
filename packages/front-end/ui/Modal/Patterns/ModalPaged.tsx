import { ReactNode, useEffect, useRef, useState } from "react";
import { Box } from "@radix-ui/themes";
import { PiArrowLeft, PiCaretRight } from "react-icons/pi";
import Button from "@/ui/Button";
import Stepper from "@/ui/Stepper";
import { Size, TrackingEventModalProps, useModalContext } from "@/ui/Modal";
import { useModalForm } from "../ModalForm";
import ModalBase, { CtaBlocked, CtaColor } from "../internal/ModalBase";

export type ModalPage = {
  id: string;
  label: string;
  content: ReactNode;
  hidden?: boolean;
  // A string disables Next/Submit and says why in a tooltip.
  blocked?: CtaBlocked;
  // Runs before leaving the page forward; throw to stay and show the error.
  onNext?: () => void | Promise<void>;
  // Only for a page whose Next does more than move on.
  nextLabel?: string;
  aboveFooterContent?: ReactNode;
  size?: Size;
};

export type Props = TrackingEventModalProps & {
  open: boolean;
  close: () => void;
  header: ReactNode;
  headerAction?: ReactNode;
  subheader?: ReactNode;
  size?: Size;
  pages: ModalPage[];
  showSteps?: boolean;
  page?: string;
  setPage?: (id: string) => void;
  // Back on the first page, e.g. to an earlier mode of that page.
  onBack?: () => void;
  cta?: string;
  ctaColor?: CtaColor;
  closeCta?: string;
  // Eases the modal's width and height between pages; on unless false.
  animateResize?: boolean;
  submit: () => void | Promise<void>;
  // Shown after a submit in place of closing, with only a Close button.
  done?: {
    header: ReactNode;
    content: ReactNode;
    action?: ReactNode;
  };
};

function getActiveIndex(
  pages: ModalPage[],
  visible: ModalPage[],
  id: string | undefined,
) {
  const index = visible.findIndex((p) => p.id === id);
  if (index >= 0) return index;
  // A hidden page falls back to the nearest visible page before it.
  const at = pages.findIndex((p) => p.id === id);
  return Math.max(0, visible.filter((p) => pages.indexOf(p) < at).length - 1);
}

function PageChangeTracking({
  page,
  index,
  count,
}: {
  page: ModalPage;
  index: number;
  count: number;
}) {
  const { sendTrackingEvent, scrollBodyToTop } = useModalContext();
  const lastId = useRef(page.id);
  useEffect(() => {
    if (lastId.current === page.id) return;
    lastId.current = page.id;
    scrollBodyToTop();
    sendTrackingEvent("modal-page-change", {
      step: index + 1,
      steps: count,
      pageName: page.label,
    });
  }, [page, index, count, scrollBodyToTop, sendTrackingEvent]);
  return null;
}

function PageStepper({
  visible,
  activeIndex,
  goTo,
}: {
  visible: ModalPage[];
  activeIndex: number;
  goTo: (index: number) => Promise<void>;
}) {
  const { setError } = useModalContext();
  const { loading } = useModalForm();
  const firstBlocked = visible.findIndex(
    (p, i) => i >= activeIndex && !!p.blocked,
  );
  return (
    <Stepper
      current={activeIndex}
      steps={visible.map((p, i) => ({
        label: p.label,
        disabled: loading || (firstBlocked >= 0 && i > firstBlocked),
      }))}
      onSelect={async (i) => {
        setError(null);
        try {
          await goTo(i);
        } catch (e) {
          setError(e.message);
        }
      }}
    />
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  const { loading } = useModalForm();
  return (
    <Button
      variant="ghost"
      icon={<PiArrowLeft />}
      onClick={onClick}
      disabled={loading}
    >
      Back
    </Button>
  );
}

// Steps through pages with Back / Next and submits on the last one. With one
// visible page it renders exactly like ModalStandard.
export default function ModalPaged({
  pages,
  showSteps = true,
  page,
  setPage,
  onBack,
  size,
  cta = "Save",
  ctaColor,
  submit,
  done,
  animateResize = true,
  close,
  ...props
}: Props) {
  const [ownPage, setOwnPage] = useState(page ?? pages[0]?.id);
  const [finished, setFinished] = useState(false);
  const requested = page ?? ownPage;
  const visible = pages.filter((p) => !p.hidden);
  const activeIndex = getActiveIndex(pages, visible, requested);
  const active = visible[activeIndex];
  const isLast = activeIndex === visible.length - 1;

  const select = (id: string) => {
    setOwnPage(id);
    setPage?.(id);
  };

  const goTo = async (target: number) => {
    for (let i = activeIndex; i < target; i++) {
      try {
        await visible[i].onNext?.();
      } catch (e) {
        select(visible[i].id);
        throw e;
      }
    }
    select(visible[target].id);
  };

  if (finished && done) {
    return (
      <ModalBase
        {...props}
        subheader={undefined}
        header={done.header}
        close={close}
        closeCta="Close"
        size={size}
        resizeKey={animateResize ? "done" : null}
        footerStart={
          done.action ? (
            // Offsets the footer's leftward pull so this lines up with the body.
            <Box ml="3">{done.action}</Box>
          ) : undefined
        }
      >
        {done.content}
      </ModalBase>
    );
  }

  if (!active) return null;

  const back =
    activeIndex > 0 ? () => select(visible[activeIndex - 1].id) : onBack;

  return (
    <ModalBase
      {...props}
      close={close}
      size={active.size ?? size}
      resizeKey={animateResize ? active.id : null}
      aboveBody={
        showSteps && visible.length > 1 ? (
          <PageStepper
            visible={visible}
            activeIndex={activeIndex}
            goTo={goTo}
          />
        ) : undefined
      }
      footerStart={back ? <BackButton onClick={back} /> : undefined}
      aboveFooterContent={active.aboveFooterContent}
      onSubmit={async () => {
        await active.onNext?.();
        if (!isLast) {
          select(visible[activeIndex + 1].id);
          return;
        }
        await submit();
        if (done) setFinished(true);
        else close();
      }}
      trackOnSubmit={isLast}
      cta={isLast ? cta : (active.nextLabel ?? "Next")}
      ctaColor={isLast ? ctaColor : undefined}
      ctaBlocked={active.blocked ?? false}
      ctaIcon={isLast ? undefined : <PiCaretRight />}
      ctaIconPosition="right"
    >
      <PageChangeTracking
        page={active}
        index={activeIndex}
        count={visible.length}
      />
      {active.content}
    </ModalBase>
  );
}
