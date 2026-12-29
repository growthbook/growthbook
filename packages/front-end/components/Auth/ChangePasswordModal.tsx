import { FC } from "react";
import { useForm } from "react-hook-form";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import Field from "@/components/Forms/Field";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Callout from "@/ui/Callout";

const ChangePasswordModal: FC<{
  close: () => void;
}> = ({ close }) => {
  const form = useForm({
    defaultValues: {
      currentPassword: "",
      newPassword: "",
    },
  });
  const { apiCall } = useAuth();
  const flush = { marginBottom: 0 };

  return (
    <ModalPaged
      trackingEventModalType=""
      header="Change Password"
      open={true}
      close={close}
      cta="Change Password"
      submit={validatedSubmit(form, async (data) => {
        await apiCall("/auth/change-password", {
          method: "POST",
          body: JSON.stringify(data),
        });
      })}
      done={{
        header: "Change Password",
        content: (
          <Callout status="success">Password successfully changed</Callout>
        ),
      }}
      pages={[
        {
          id: "password",
          label: "Password",
          content: (
            <Flex direction="column" gap="4">
              <Field
                label="Current Password"
                type="password"
                required
                minLength={8}
                autoComplete="current-password"
                {...form.register("currentPassword")}
                helpText={
                  <>
                    Can&apos;t remember your current password? Log out and click
                    on <strong>Forgot&nbsp;Password</strong> to reset it.
                  </>
                }
                containerStyle={flush}
              />
              <Field
                label="New Password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                {...form.register("newPassword")}
                containerStyle={flush}
              />
            </Flex>
          ),
        },
      ]}
    />
  );
};
export default ChangePasswordModal;
