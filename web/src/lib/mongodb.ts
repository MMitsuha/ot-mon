import "server-only";

import { type Document, MongoClient } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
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

// Keep the connection across development reloads and module-local otherwise.
type ClientCache = { _mongoClientPromise?: Promise<MongoClient> };
const cache: ClientCache =
  process.env.NODE_ENV === "development" ? (globalThis as ClientCache) : {};

async function getDb() {
  const pending = (cache._mongoClientPromise ??= new MongoClient(uri).connect());
  try {
    const client = await pending;
    return client.db(dbName);
  } catch (error) {
    // A later request may already have started a new connection.
    if (cache._mongoClientPromise === pending) {
      cache._mongoClientPromise = undefined;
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

/** Historic samples remain browsable even after a device leaves the fleet. */
export async function monitoredFleet(deviceIp: string) {
  if (deviceIp !== ALL_DEVICES) return undefined;
  const devices = await aggregate<{ device_ip: string }>(DEVICES_COLLECTION, [
    { $match: { disable: { $ne: true } } },
    { $project: { _id: 0, device_ip: 1 } },
  ]);
  return devices.map((d) => d.device_ip);
}
