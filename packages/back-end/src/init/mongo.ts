import { readFileSync } from "fs";
import mongoose, { ConnectOptions } from "mongoose";
import { MONGODB_URI } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { getConnectionStringWithDeprecatedKeysMigrated } from "back-end/src/util/mongo.util";

// Mongoose 7 defaults this to false; keep stripping unknown filter paths as 6 did.
mongoose.set("strictQuery", true);

// Failures the URI migration can't repair, with what the admin must change
function throwIfUnrecoverable(e: unknown) {
  if (!(e instanceof Error)) return;
  // The driver names the server's version and the minimum it supports
  if (e.message.includes("reports maximum wire version")) {
    logger.error(
      e,
      "GrowthBook requires MongoDB 4.4 or later. Upgrade your MongoDB server, then restart GrowthBook.",
    );
    throw new Error("MongoDB 4.4 or later is required.");
  }
  if (e.message.includes("cannot be provided when using MONGODB-AWS")) {
    logger.error(
      e,
      "MONGODB_URI can no longer contain AWS credentials. Remove them from the URI and set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (plus AWS_SESSION_TOKEN for temporary credentials), or use an instance role, then restart GrowthBook.",
    );
    throw new Error("AWS credentials in MONGODB_URI are not supported.");
  }
}

export default async (): Promise<void> => {
  let uri = MONGODB_URI;
  if (process.env.NODE_ENV === "test") {
    uri = process.env.MONGO_URL || "";
  }

  const mongooseOpts: ConnectOptions = {
    bufferCommands: false,
    autoCreate: true,
    autoIndex: true,
  };

  // Connect to MongoDB
  try {
    // in Mongoose 7.x, connect will no longer return a Mongoose client
    await mongoose.connect(uri, mongooseOpts);
  } catch (e) {
    throwIfUnrecoverable(e);
    logger.warn(
      e,
      "Failed to connect to MongoDB. Retrying with deprecated connection string options migrated",
    );

    try {
      const {
        url: modifiedUri,
        success,
        remapped,
        dropped,
        tlsFiles,
        unsupported,
      } = getConnectionStringWithDeprecatedKeysMigrated(uri);
      if (!success) {
        throw new Error("mongodb connection string invalid");
      }

      // Log problematic fields before attempting to reconnect
      if (unsupported.length) {
        logger.error(`mongodb unsupported fields: ${unsupported.join(", ")}`);
      }
      if (remapped.length) {
        logger.warn(
          `mongodb deprecated fields remapped: ${remapped.join(", ")}`,
        );
      }
      if (dropped.length) {
        logger.warn(
          `mongodb fields the driver no longer supports, removed: ${dropped.join(", ")}`,
        );
      }

      await mongoose.connect(modifiedUri, {
        ...mongooseOpts,
        ...(tlsFiles && {
          cert: readFileSync(tlsFiles.cert),
          key: readFileSync(tlsFiles.key),
          passphrase: tlsFiles.passphrase,
        }),
      });
    } catch (e) {
      throwIfUnrecoverable(e);
      logger.error(e, "Failed to connect to MongoDB after retrying");
      throw new Error("MongoDB connection error.");
    }
  }
};
