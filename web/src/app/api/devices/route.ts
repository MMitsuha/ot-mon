import { NextResponse } from "next/server";
import { listDevices } from "@/lib/mongodb";

export async function GET() {
  return NextResponse.json(await listDevices());
}
