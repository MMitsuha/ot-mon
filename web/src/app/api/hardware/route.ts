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
      {
        $addFields: {
          // use current usage
          cpuUsage: toDoubleOrZero({ $arrayElemAt: ["$cpu.usage", 0] }),
          memTotal: {
            $ifNull: [{ $arrayElemAt: ["$mem.total", 0] }, 0],
          },
          memFree: {
            $ifNull: [{ $arrayElemAt: ["$mem.available", 0] }, 0],
          },
          diskTotal: {
            $sum: {
              $map: {
                input: { $ifNull: ["$disk.disk_info", []] },
                as: "d",
                in: "$$d.total",
              },
            },
          },
          diskUsed: {
            $sum: {
              $map: {
                input: { $ifNull: ["$disk.disk_info", []] },
                as: "d",
                in: "$$d.used",
              },
            },
          },
          // io[0] = current, io[1] = peak hour
          _ioDevices: objectToArrayOrEmpty({ $arrayElemAt: ["$io", 0] }),
          _ioPeakDevices: objectToArrayOrEmpty({
            $arrayElemAt: ["$io", 1],
          }),
        },
      },
      {
        $addFields: {
          ioMaxUtil: {
            $max: {
              $map: {
                input: "$_ioDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.util"),
              },
            },
          },
          ioTotalRead: {
            $sum: {
              $map: {
                input: "$_ioDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.rkbs"),
              },
            },
          },
          ioTotalWrite: {
            $sum: {
              $map: {
                input: "$_ioDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.wkbs"),
              },
            },
          },
          ioPeakMaxUtil: {
            $max: {
              $map: {
                input: "$_ioPeakDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.util"),
              },
            },
          },
          ioPeakTotalRead: {
            $sum: {
              $map: {
                input: "$_ioPeakDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.rkbs"),
              },
            },
          },
          ioPeakTotalWrite: {
            $sum: {
              $map: {
                input: "$_ioPeakDevices",
                as: "d",
                in: toDoubleOrZero("$$d.v.wkbs"),
              },
            },
          },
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
          cpuUsage: { $avg: "$cpuUsage" },
          memTotal: { $last: "$memTotal" },
          memFree: { $avg: "$memFree" },
          diskTotal: { $last: "$diskTotal" },
          diskUsed: { $last: "$diskUsed" },
          ioMaxUtil: { $avg: "$ioMaxUtil" },
          ioTotalRead: { $avg: "$ioTotalRead" },
          ioTotalWrite: { $avg: "$ioTotalWrite" },
          ioPeakMaxUtil: { $last: "$ioPeakMaxUtil" },
          ioPeakTotalRead: { $last: "$ioPeakTotalRead" },
          ioPeakTotalWrite: { $last: "$ioPeakTotalWrite" },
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
          cpuUsage: { $round: ["$cpuUsage", 1] },
          memTotal: 1,
          memUsed: {
            $round: [{ $subtract: ["$memTotal", "$memFree"] }, 0],
          },
          memUsedPercent: {
            $round: [
              {
                $multiply: [
                  {
                    $divide: [
                      { $subtract: ["$memTotal", "$memFree"] },
                      { $max: ["$memTotal", 1] },
                    ],
                  },
                  100,
                ],
              },
              1,
            ],
          },
          diskTotal: 1,
          diskUsed: 1,
          diskUsedPercent: {
            $round: [
              {
                $multiply: [
                  {
                    $divide: ["$diskUsed", { $max: ["$diskTotal", 1] }],
                  },
                  100,
                ],
              },
              1,
            ],
          },
          ioMaxUtil: { $round: [{ $ifNull: ["$ioMaxUtil", 0] }, 1] },
          ioTotalReadKbs: { $round: [{ $ifNull: ["$ioTotalRead", 0] }, 0] },
          ioTotalWriteKbs: { $round: [{ $ifNull: ["$ioTotalWrite", 0] }, 0] },
          ioPeakMaxUtil: {
            $round: [{ $ifNull: ["$ioPeakMaxUtil", 0] }, 1],
          },
          ioPeakTotalReadKbs: {
            $round: [{ $ifNull: ["$ioPeakTotalRead", 0] }, 0],
          },
          ioPeakTotalWriteKbs: {
            $round: [{ $ifNull: ["$ioPeakTotalWrite", 0] }, 0],
          },
        },
      },
    ])
    .toArray();

  return NextResponse.json(results);
}
