import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { parseYesterdayQuery } from "@/lib/api";

export async function GET(request: NextRequest) {
  const query = parseYesterdayQuery(request.nextUrl.searchParams);
  if (!query.ok) {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }

  const matchStage: Record<string, unknown> = {
    device_ip: query.value.deviceIp,
    timestamp: { $gte: query.value.start, $lt: query.value.end },
  };

  const db = await getDb();
  const results = await db
    .collection("pppoe_status")
    .aggregate([
      { $match: matchStage },
      {
        $addFields: {
          totalDown: { $sum: "$multidial.downspeed" },
          totalUp: { $sum: "$multidial.upspeed" },
        },
      },
      {
        $setWindowFields: {
          sortBy: { timestamp: 1 },
          output: {
            nextTs: { $shift: { output: "$timestamp", by: 1, default: null } },
          },
        },
      },
      {
        $addFields: {
          effectiveNextTs: {
            $cond: [
              { $eq: ["$nextTs", null] },
              {
                $min: [
                  query.value.end,
                  {
                    $dateAdd: {
                      startDate: "$timestamp",
                      unit: "second",
                      amount: 60,
                    },
                  },
                ],
              },
              "$nextTs",
            ],
          },
        },
      },
      {
        $addFields: {
          // Cap delta at 120s so a polling gap doesn't get attributed
          // to whatever speed happened to be sampled before it. The final
          // sample also stops at the requested end boundary.
          deltaSec: {
            $max: [
              0,
              {
                $min: [
                  120,
                  {
                    $divide: [
                      { $subtract: ["$effectiveNextTs", "$timestamp"] },
                      1000,
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
      {
        $group: {
          _id: null,
          downBytes: { $sum: { $multiply: ["$totalDown", "$deltaSec"] } },
          upBytes: { $sum: { $multiply: ["$totalUp", "$deltaSec"] } },
          sampleCount: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 0,
          downBytes: { $round: ["$downBytes", 0] },
          upBytes: { $round: ["$upBytes", 0] },
          sampleCount: 1,
        },
      },
    ])
    .toArray();

  const data = results[0] ?? { downBytes: 0, upBytes: 0, sampleCount: 0 };
  return NextResponse.json(data);
}
