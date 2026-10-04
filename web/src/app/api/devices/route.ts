import { NextResponse } from "next/server";
import { aggregate, PPPOE_STATUS_COLLECTION } from "@/lib/mongodb";
import { devicesPipeline } from "@/lib/pipelines";
import type { DeviceInfo } from "@/lib/types";

export async function GET() {
  const devices = await aggregate<DeviceInfo>(
    PPPOE_STATUS_COLLECTION,
    devicesPipeline(),
  );

  return NextResponse.json(devices);
}
