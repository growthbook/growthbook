import React from "react";
import { useForm } from "react-hook-form";
import { Flex } from "@radix-ui/themes";
import { ExpandedMember } from "shared/types/organization";
import Text from "@/ui/Text";
import Field from "@/components/Forms/Field";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Callout from "@/ui/Callout";
import { useAuth } from "@/services/auth";

type Props = {
  member: ExpandedMember;
  close: () => void;
};

export default function AdminSetPasswordModal({ member, close }: Props) {
  const { apiCall } = useAuth();
  const form = useForm({
    defaultValues: {
      updatedPassword: "",
    },
  });

  return (
    <ModalPaged
      trackingEventModalType=""
      close={close}
      header="Change Password"
      open={true}
      submit={validatedSubmit(form, async (data) => {
        await apiCall(`/member/${member.id}/admin-password-reset`, {
          method: "PUT",
          credentials: "include",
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
              <Text as="p">
                Sets a new password for <strong>{member.name}</strong>. This
                also signs them out everywhere and, unless they belong to
                another organization, turns off their multi-factor
                authentication (MFA).
              </Text>
              <Field
                label="New password"
                helpText="At least 8 characters"
                type="password"
                required
                minLength={8}
                {...form.register("updatedPassword")}
                containerStyle={{ marginBottom: 0 }}
              />
            </Flex>
          ),
        },
      ]}
    />
  );
}
