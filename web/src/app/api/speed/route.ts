import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { parseHistoryQuery } from "@/lib/api";

export async function GET(request: NextRequest) {
  const query = parseHistoryQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const db = await getDb();
  const matchStage: Record<string, unknown> = {
    device_ip: query.value.deviceIp,
    timestamp: { $gte: query.value.startDate },
  };

  const results = await db
    .collection("pppoe_status")
    .aggregate([
      { $match: matchStage },
      { $sort: { timestamp: 1 } },
      {
        $addFields: {
          totalDown: { $sum: "$multidial.downspeed" },
          totalUp: { $sum: "$multidial.upspeed" },
        },
      },
      {
        $group: {
          _id: {
            $dateTrunc: {
              date: "$timestamp",
              unit: "minute",
              binSize: query.value.intervalMinutes,
            },
          },
          avgDown: { $avg: "$totalDown" },
          avgUp: { $avg: "$totalUp" },
          connectedLine: { $last: "$connectedline" },
          totalLine: { $last: "$totalline" },
        },
      },
      { $sort: { _id: 1 } },
      {
        $project: {
          _id: 0,
          timestamp: {
            $dateToString: {
              format: "%Y-%m-%dT%H:%M:%S.000Z",
              date: "$_id",
            },
          },
          totalDownSpeed: { $round: ["$avgDown", 0] },
          totalUpSpeed: { $round: ["$avgUp", 0] },
          connectedLine: 1,
          totalLine: 1,
        },
      },
    ])
    .toArray();

  return NextResponse.json(results);
}
