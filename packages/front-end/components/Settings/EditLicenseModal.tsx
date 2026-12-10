import React, { FC, useState } from "react";
import { useForm } from "react-hook-form";
import { Box, Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import styles from "./EditLicenseForm.module.scss";

const EditLicenseModal: FC<{
  close: () => void;
  mutate: () => Promise<unknown>;
}> = ({ close, mutate }) => {
  const { license, updateUser } = useUser();
  const { apiCall } = useAuth();
  const [closeCta, setCloseCta] = useState("Cancel");
  const [successMessage, setSuccessMessage] = useState("");
  const [editField, setEditField] = useState(!license);

  const form = useForm({
    defaultValues: {
      licenseKey: "",
    },
  });

  return (
    <ModalStandard
      trackingEventModalType=""
      header="Enter License Key"
      open={true}
      close={close}
      submit={validatedSubmit(form, async (value) => {
        await apiCall("/organization/license", {
          method: "PUT",
          body: JSON.stringify(value),
        });
        await updateUser();
        await mutate();
        setCloseCta("Close");
        setEditField(false);
        setSuccessMessage("License key accepted. Thank you!");
        throw new StopSubmit();
      })}
      cta="Save"
      ctaEnabled={editField && form.watch("licenseKey").length > 0}
      closeCta={closeCta}
    >
      {editField ? (
        <Field
          label="License Key"
          className={styles.textarea}
          textarea={true}
          minRows={12}
          maxRows={12}
          required
          {...form.register("licenseKey")}
          placeholder={
            license
              ? "License key present. Enter a new key here."
              : "Enter a license key here."
          }
          containerStyle={{ marginBottom: 0 }}
        />
      ) : (
        <Flex direction="column" gap="4">
          <Box>
            <label>Enter License Key</label>
            <Flex gap="3" align="center" wrap="wrap">
              <div
                className="form-control bg-disabled text-center text-muted"
                style={{
                  width: 300,
                  maxWidth: "100%",
                  pointerEvents: "none",
                  overflow: "hidden",
                }}
              >
                *******************************************
              </div>
              <Button variant="outline" onClick={() => setEditField(true)}>
                Change
              </Button>
            </Flex>
          </Box>
          {successMessage ? (
            <Callout status="success">{successMessage}</Callout>
          ) : (
            <Callout status="warning">
              You already have an active license. Click &quot;Change&quot; to
              enter a new license key.
            </Callout>
          )}
        </Flex>
      )}
    </ModalStandard>
  );
};
export default EditLicenseModal;
