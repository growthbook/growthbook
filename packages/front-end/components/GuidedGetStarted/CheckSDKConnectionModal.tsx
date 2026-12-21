import { SDKConnectionInterface } from "shared/types/sdk-connection";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import ConnectionDiagram from "@/components/Features/SDKConnections/ConnectionDiagram";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";

type Props = {
  close: () => void;
  connection: SDKConnectionInterface;
  mutate: () => Promise<unknown>;
  goToNextStep?: () => void;
  cta?: string;
  showModalClose?: boolean;
};

export default function CheckSDKConnectionModal({
  close,
  connection,
  mutate,
  goToNextStep,
  cta = "Save",
  showModalClose,
}: Props) {
  const permissionsUtil = usePermissionsUtil();
  const canUpdate = permissionsUtil.canUpdateSDKConnection(connection, {});
  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      header="Check SDK Connection"
      size="xl"
      close={close}
      // Without showModalClose the CTA is the only way on, and it moves on
      // without closing.
      closeCta={showModalClose ? "Close" : null}
      dismissible={!!showModalClose}
      cta={cta}
      submit={() => {
        goToNextStep?.();
        if (!showModalClose) throw new StopSubmit();
      }}
    >
      <ConnectionDiagram
        connection={connection}
        mutate={mutate}
        canUpdate={canUpdate}
      />
    </ModalStandard>
  );
}
