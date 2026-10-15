import { NextResponse } from "next/server";
import {
  aggregate,
  DEVICES_COLLECTION,
  PPPOE_STATUS_COLLECTION,
} from "@/lib/mongodb";
import { devicesPipeline } from "@/lib/pipelines";
import type { DeviceInfo } from "@/lib/types";

export async function GET() {
  const devices = await aggregate<DeviceInfo>(
    PPPOE_STATUS_COLLECTION,
    devicesPipeline(DEVICES_COLLECTION),
  );

  return NextResponse.json(devices);
}
