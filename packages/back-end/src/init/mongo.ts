import { readFileSync } from "fs";
import mongoose, { ConnectOptions } from "mongoose";
import { MONGODB_URI } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import {
  getConnectionStringWithDeprecatedKeysMigrated,
  setMongooseDefaults,
} from "back-end/src/util/mongo.util";

setMongooseDefaults();

// The driver names the server's version and the minimum it supports
function throwIfServerTooOld(e: unknown) {
  if (
    e instanceof Error &&
    e.message.includes("reports maximum wire version")
  ) {
    logger.error(
      e,
      "GrowthBook requires MongoDB 4.4 or later. Upgrade your MongoDB server, then restart GrowthBook.",
    );
    throw new Error("MongoDB 4.4 or later is required.");
  }
}

// Driver 4 fell back to SCRAM-SHA-1; driver 7 falls back to SCRAM-SHA-256, which DocumentDB 5.0 rejects
async function connect(uri: string, options: ConnectOptions) {
  try {
    // in Mongoose 7.x, connect will no longer return a Mongoose client
    await mongoose.connect(uri, options);
  } catch (e) {
    if (
      !(e instanceof Error) ||
      !e.message.includes("Unsupported mechanism") ||
      /[?&]authMechanism=(?!DEFAULT(&|$))/i.test(uri)
    ) {
      throw e;
    }
    logger.warn(e, "Retrying MongoDB connection with SCRAM-SHA-1");
    await mongoose.connect(uri, { ...options, authMechanism: "SCRAM-SHA-1" });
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
    await connect(uri, mongooseOpts);
  } catch (e) {
    throwIfServerTooOld(e);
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
        awsCredentials,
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

      await connect(modifiedUri, {
        ...mongooseOpts,
        ...(tlsFiles && {
          cert: readFileSync(tlsFiles.cert),
          key: readFileSync(tlsFiles.key),
          passphrase: tlsFiles.passphrase,
        }),
        ...(awsCredentials && {
          authMechanismProperties: {
            AWS_CREDENTIAL_PROVIDER: async () => awsCredentials,
          },
        }),
      });
    } catch (e) {
      throwIfServerTooOld(e);
      logger.error(e, "Failed to connect to MongoDB after retrying");
      throw new Error("MongoDB connection error.");
    }
  }
};
