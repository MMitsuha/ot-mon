import "server-only";

import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI || "mongodb://localhost:27017";
const dbName = process.env.MONGODB_DATABASE || "ot_mon";

let clientPromise: Promise<MongoClient> | undefined;

declare global {
  var _mongoClientPromise: Promise<MongoClient> | undefined;
}

function getClientPromise(): Promise<MongoClient> {
  if (process.env.NODE_ENV === "development") {
    globalThis._mongoClientPromise ??= new MongoClient(uri).connect();
    return globalThis._mongoClientPromise;
  }

  clientPromise ??= new MongoClient(uri).connect();
  return clientPromise;
}

export async function getDb() {
  const pendingClient = getClientPromise();

  try {
    const client = await pendingClient;
    return client.db(dbName);
  } catch (error) {
    // A rejected connection promise cannot recover by itself. Clear only the
    // failed attempt so a later request can reconnect after MongoDB recovers.
    if (process.env.NODE_ENV === "development") {
      if (globalThis._mongoClientPromise === pendingClient) {
        globalThis._mongoClientPromise = undefined;
      }
    } else if (clientPromise === pendingClient) {
      clientPromise = undefined;
    }
    throw error;
  }
}
