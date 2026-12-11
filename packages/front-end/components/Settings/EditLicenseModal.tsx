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
          label="License key"
          size="md"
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
          <Flex gap="3" align="end">
            <Box flexGrow="1" minWidth="0">
              <Field
                label="License key"
                size="md"
                value="••••••••••••••••••••••••"
                disabled
                readOnly
                containerStyle={{ marginBottom: 0 }}
              />
            </Box>
            <Button variant="outline" onClick={() => setEditField(true)}>
              Change
            </Button>
          </Flex>
          {successMessage ? (
            <Callout status="success">{successMessage}</Callout>
          ) : (
            <Callout status="info">
              You already have an active license. Change it to enter a new key
            </Callout>
          )}
        </Flex>
      )}
    </ModalStandard>
  );
};
export default EditLicenseModal;
