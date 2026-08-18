import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";

export async function GET() {
  const db = await getDb();
  const devices = await db
    .collection("pppoe_status")
    .aggregate([
      {
        $match: {
          device_ip: { $type: "string", $ne: "" },
        },
      },
      // This order matches the daemon's compound index and makes $first
      // deterministic without globally sorting every retained sample.
      { $sort: { device_ip: 1, timestamp: -1 } },
      {
        $group: {
          _id: "$device_ip",
          device_name: { $first: "$device_name" },
        },
      },
      {
        $project: {
          _id: 0,
          device_ip: "$_id",
          device_name: {
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: "$device_name" }, "string"] },
                  { $ne: ["$device_name", ""] },
                ],
              },
              "$device_name",
              "$_id",
            ],
          },
        },
      },
      { $sort: { device_name: 1, device_ip: 1 } },
    ])
    .toArray();

  return NextResponse.json(devices);
}
