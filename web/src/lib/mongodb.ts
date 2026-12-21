import "server-only";

import { type Document, MongoClient } from "mongodb";
import { devicesPipeline } from "@/lib/pipelines";
import type { DeviceInfo } from "@/lib/types";

const uri = process.env.MONGODB_URI || "mongodb://localhost:27017";
const dbName = process.env.MONGODB_DATABASE || "ot_mon";

// Collections written by the daemon: its configured devices at startup, then
// the poller's samples and the relogin workflow's events.
const DEVICES_COLLECTION = "devices";
export const PPPOE_STATUS_COLLECTION = "pppoe_status";
export const HARDWARE_STATUS_COLLECTION = "hardware_status";
export const RELOGIN_EVENTS_COLLECTION = "relogin_events";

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

export async function aggregate<T extends Document>(
  collection: string,
  pipeline: Document[],
): Promise<T[]> {
  const db = await getDb();
  return db.collection(collection).aggregate<T>(pipeline).toArray();
}

/** The same list drives the selector, initial page render, and fleet events. */
export function listDevices() {
  return aggregate<DeviceInfo>(
    PPPOE_STATUS_COLLECTION,
    devicesPipeline(DEVICES_COLLECTION),
  );
}
