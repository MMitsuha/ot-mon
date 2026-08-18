import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { parseHistoryQuery } from "@/lib/api";
import {
  objectToArrayOrEmpty,
  toDoubleOrZero,
} from "@/lib/mongo-aggregation";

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
    .collection("hardware_status")
    .aggregate([
      { $match: matchStage },
      { $sort: { timestamp: 1 } },
      // Expand per-disk
      { $unwind: "$disk.disk_info" },
      // Match io[0] entry by SN
      {
        $addFields: {
          _diskSn: "$disk.disk_info.sn",
          _ioMatch: {
            $arrayElemAt: [
              {
                $filter: {
                  input: objectToArrayOrEmpty({
                    $arrayElemAt: ["$io", 0],
                  }),
                  as: "kv",
                  cond: { $eq: ["$$kv.v.sn", "$disk.disk_info.sn"] },
                },
              },
              0,
            ],
          },
        },
      },
      // Group by time bucket + SN
      {
        $group: {
          _id: {
            bucket: {
              $dateTrunc: {
                date: "$timestamp",
                unit: "minute",
                binSize: query.value.intervalMinutes,
              },
            },
            sn: "$_diskSn",
          },
          diskType: { $last: "$disk.disk_info.disk_type" },
          total: { $last: "$disk.disk_info.total" },
          used: { $last: "$disk.disk_info.used" },
          rkbs: {
            $avg: toDoubleOrZero("$_ioMatch.v.rkbs"),
          },
          wkbs: {
            $avg: toDoubleOrZero("$_ioMatch.v.wkbs"),
          },
          rAwait: {
            $avg: toDoubleOrZero("$_ioMatch.v.r_await"),
          },
          wAwait: {
            $avg: toDoubleOrZero("$_ioMatch.v.w_await"),
          },
          svctm: {
            $avg: toDoubleOrZero("$_ioMatch.v.svctm"),
          },
          util: {
            $avg: toDoubleOrZero("$_ioMatch.v.util"),
          },
        },
      },
      { $sort: { "_id.bucket": 1 } },
      {
        $project: {
          _id: 0,
          timestamp: {
            $dateToString: {
              format: "%Y-%m-%dT%H:%M:%S.000Z",
              date: "$_id.bucket",
            },
          },
          sn: "$_id.sn",
          diskType: 1,
          total: 1,
          used: 1,
          rkbs: { $round: ["$rkbs", 1] },
          wkbs: { $round: ["$wkbs", 1] },
          rAwait: { $round: ["$rAwait", 1] },
          wAwait: { $round: ["$wAwait", 1] },
          svctm: { $round: ["$svctm", 1] },
          util: { $round: ["$util", 1] },
        },
      },
      // Re-group by SN to produce one array per disk
      {
        $group: {
          _id: "$sn",
          diskType: { $last: "$diskType" },
          total: { $last: "$total" },
          data: { $push: "$$ROOT" },
        },
      },
      { $sort: { _id: 1 } },
      {
        $project: {
          _id: 0,
          sn: "$_id",
          diskType: 1,
          total: 1,
          data: 1,
        },
      },
    ])
    .toArray();

  return NextResponse.json(results);
}
