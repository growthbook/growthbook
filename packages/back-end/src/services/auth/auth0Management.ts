import { fetch } from "back-end/src/util/http.util";
import {
  AUTH0_MANAGEMENT_CLIENT_ID,
  AUTH0_MANAGEMENT_CLIENT_SECRET,
  AUTH0_MANAGEMENT_DOMAIN,
} from "back-end/src/util/secrets";

let cachedToken: { token: string; expires: number } | null = null;

async function getManagementToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now()) return cachedToken.token;

  const res = await fetch(`https://${AUTH0_MANAGEMENT_DOMAIN}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: AUTH0_MANAGEMENT_CLIENT_ID,
      client_secret: AUTH0_MANAGEMENT_CLIENT_SECRET,
      audience: `https://${AUTH0_MANAGEMENT_DOMAIN}/api/v2/`,
    }),
  });
  if (!res.ok) {
    throw new Error(`Auth0 token request failed with status ${res.status}`);
  }
  const { access_token, expires_in } = (await res.json()) as {
    access_token: string;
    expires_in: number;
  };
  // Renew a minute early so a request never goes out with a token about to expire
  cachedToken = {
    token: access_token,
    expires: Date.now() + (expires_in - 60) * 1000,
  };
  return access_token;
}

// Needs a machine-to-machine application with the `update:users` scope
export async function resendVerificationEmail(authSubject: string) {
  if (!AUTH0_MANAGEMENT_DOMAIN || !AUTH0_MANAGEMENT_CLIENT_ID) {
    throw new Error("Verification emails are not configured");
  }
  const res = await fetch(
    `https://${AUTH0_MANAGEMENT_DOMAIN}/api/v2/jobs/verification-email`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await getManagementToken()}`,
      },
      body: JSON.stringify({ user_id: authSubject }),
    },
  );
  if (!res.ok) {
    throw new Error(
      `Auth0 verification email failed with status ${res.status}`,
    );
  }
}
