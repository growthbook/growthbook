/***
 * This file is used to store the installation ID of the app.
 * Each installation (dev, prod, etc.) has a unique ID.
 * This is used as a singleton to identify the installation when registering licenses.
 * The installation name is a user-settable friendly name for the installation
 * for multi-org installations where we can't use the org name.
 */
import { randomUUID } from "crypto";
import mongoose from "mongoose";
import { InstallationInterface } from "back-end/types/installation";

const InstallationSchema = new mongoose.Schema({
  id: String,
  name: String,
});

export type InstallationDocument = mongoose.Document & InstallationInterface;

export const InstallationModel = mongoose.model<InstallationInterface>(
  "Installation",
  InstallationSchema,
);

function toInterface(doc: InstallationDocument): InstallationInterface {
  return doc.toJSON<InstallationInterface>();
}

export async function getInstallation(): Promise<InstallationInterface> {
  const installation = await InstallationModel.findOne({});
  if (installation) {
    return toInterface(installation);
  } else {
    const installationId = `installation-${randomUUID()}`;
    return toInterface(await InstallationModel.create({ id: installationId }));
  }
}

// The installation doc is a singleton and rarely changes, so cache it for
// hot paths (TTL covers renames made by other instances)
const INSTALLATION_CACHE_TTL = 15 * 60 * 1000;
let installationCache: {
  installation: InstallationInterface;
  expires: number;
} | null = null;

export async function getInstallationCached(): Promise<InstallationInterface> {
  if (!installationCache || installationCache.expires < Date.now()) {
    installationCache = {
      installation: await getInstallation(),
      expires: Date.now() + INSTALLATION_CACHE_TTL,
    };
  }
  return installationCache.installation;
}

export async function setInstallationName(name: string): Promise<void> {
  const installation = await InstallationModel.findOne({});
  if (installation) {
    installation.name = name;
    await installation.save();
  } else {
    const installationId = `installation-${randomUUID()}`;
    await InstallationModel.create({ id: installationId, name });
  }
  installationCache = null;
}
