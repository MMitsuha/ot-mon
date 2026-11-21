import type { Document } from "mongodb";
import type { HistoryQuery, YesterdayQuery } from "@/lib/api";
import {
  isoTimestamp,
  maxOfEntries,
  minuteBucket,
  objectToArrayOrEmpty,
  roundedPercent,
  roundOrZero,
  sumOfEntries,
  toDoubleOrZero,
} from "@/lib/mongo-aggregation";

// Each sample's speed counts until the next sample, but never for longer than
// this, so a polling gap isn't attributed to whatever speed preceded it.
const MAX_SAMPLE_SECONDS = 120;
// The final sample has no successor; it counts for one poll interval.
const FINAL_SAMPLE_SECONDS = 60;

function matchHistory({ deviceIp, startDate }: HistoryQuery) {
  return {
    $match: {
      device_ip: deviceIp,
      timestamp: { $gte: startDate },
    },
  };
}

/** Totals the per-line speeds of each pppoe_status sample. */
function addLineSpeedTotals() {
  return {
    $addFields: {
      totalDown: { $sum: "$multidial.downspeed" },
      totalUp: { $sum: "$multidial.upspeed" },
    },
  };
}

/** Sums one capacity field over every disk of a hardware_status sample. */
function sumDiskInfo(field: string) {
  return {
    $sum: {
      $map: {
        input: { $ifNull: ["$disk.disk_info", []] },
        as: "d",
        in: `$$d.${field}`,
      },
    },
  };
}

/**
 * Every device that has written PPPoE status or that the daemon is
 * configured with, by its latest name and settings. Runs on pppoe_status;
 * `devicesCollection` names the daemon's device list, whose settings win, so
 * a disabled device, which writes no status, is listed all the same.
 */
export function devicesPipeline(devicesCollection: string): Document[] {
  return [
    // Non-empty string IPs: `$gt` matches only its own type. Unlike `$type`
    // it bounds the index, so with the sort below MongoDB reads just each
    // device's newest sample (a distinct scan), not every retained one.
    { $match: { device_ip: { $gt: "" } } },
    // This order matches the daemon's compound index and makes $first
    // deterministic without globally sorting every retained sample.
    { $sort: { device_ip: 1, timestamp: -1 } },
    {
      $group: {
        _id: "$device_ip",
        device_name: { $first: "$device_name" },
        dry: { $first: "$dry" },
      },
    },
    {
      $unionWith: {
        coll: devicesCollection,
        pipeline: [
          { $match: { device_ip: { $gt: "" } } },
          {
            $project: {
              _id: "$device_ip",
              device_name: 1,
              dry: 1,
              disable: 1,
              configured: { $literal: true },
            },
          },
        ],
      },
    },
    // A configured device comes before its latest sample, so $first takes
    // the daemon's current settings over the recorded ones.
    { $sort: { _id: 1, configured: -1 } },
    {
      $group: {
        _id: "$_id",
        device_name: { $first: "$device_name" },
        dry: { $first: "$dry" },
        disable: { $first: "$disable" },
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
        // Samples written before the daemon recorded `dry` count as not dry.
        dry: { $eq: ["$dry", true] },
        // Only the device list marks a device disabled; samples never do.
        disable: { $eq: ["$disable", true] },
      },
    },
    { $sort: { device_name: 1, device_ip: 1 } },
  ];
}

/** Bucketed average download/upload speed and the latest line counts. */
export function speedPipeline(query: HistoryQuery): Document[] {
  return [
    matchHistory(query),
    { $sort: { timestamp: 1 } },
    addLineSpeedTotals(),
    {
      $group: {
        _id: minuteBucket(query.intervalMinutes),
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
        timestamp: isoTimestamp("$_id"),
        totalDownSpeed: { $round: ["$avgDown", 0] },
        totalUpSpeed: { $round: ["$avgUp", 0] },
        connectedLine: 1,
        totalLine: 1,
      },
    },
  ];
}

/** Traffic estimate for [start, end): each sampled speed times its duration. */
export function yesterdayTotalPipeline(query: YesterdayQuery): Document[] {
  return [
    {
      $match: {
        device_ip: query.deviceIp,
        timestamp: { $gte: query.start, $lt: query.end },
      },
    },
    addLineSpeedTotals(),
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
              // The final sample also stops at the requested end boundary.
              $min: [
                query.end,
                {
                  $dateAdd: {
                    startDate: "$timestamp",
                    unit: "second",
                    amount: FINAL_SAMPLE_SECONDS,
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
        deltaSec: {
          $max: [
            0,
            {
              $min: [
                MAX_SAMPLE_SECONDS,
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
  ];
}

/** Bucketed CPU, memory, aggregate disk capacity, and IO for one device. */
export function hardwarePipeline(query: HistoryQuery): Document[] {
  return [
    matchHistory(query),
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
        diskTotal: sumDiskInfo("total"),
        diskUsed: sumDiskInfo("used"),
        // io[0] = current, io[1] = peak hour
        _ioDevices: objectToArrayOrEmpty({ $arrayElemAt: ["$io", 0] }),
        _ioPeakDevices: objectToArrayOrEmpty({
          $arrayElemAt: ["$io", 1],
        }),
      },
    },
    {
      $addFields: {
        ioMaxUtil: maxOfEntries("$_ioDevices", "util"),
        ioTotalRead: sumOfEntries("$_ioDevices", "rkbs"),
        ioTotalWrite: sumOfEntries("$_ioDevices", "wkbs"),
        ioPeakMaxUtil: maxOfEntries("$_ioPeakDevices", "util"),
        ioPeakTotalRead: sumOfEntries("$_ioPeakDevices", "rkbs"),
        ioPeakTotalWrite: sumOfEntries("$_ioPeakDevices", "wkbs"),
      },
    },
    {
      $group: {
        _id: minuteBucket(query.intervalMinutes),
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
        timestamp: isoTimestamp("$_id"),
        cpuUsage: { $round: ["$cpuUsage", 1] },
        memTotal: 1,
        memUsed: {
          $round: [{ $subtract: ["$memTotal", "$memFree"] }, 0],
        },
        memUsedPercent: roundedPercent(
          { $subtract: ["$memTotal", "$memFree"] },
          "$memTotal",
        ),
        diskTotal: 1,
        diskUsed: 1,
        diskUsedPercent: roundedPercent("$diskUsed", "$diskTotal"),
        ioMaxUtil: roundOrZero("$ioMaxUtil", 1),
        ioTotalReadKbs: roundOrZero("$ioTotalRead", 0),
        ioTotalWriteKbs: roundOrZero("$ioTotalWrite", 0),
        ioPeakMaxUtil: roundOrZero("$ioPeakMaxUtil", 1),
        ioPeakTotalReadKbs: roundOrZero("$ioPeakTotalRead", 0),
        ioPeakTotalWriteKbs: roundOrZero("$ioPeakTotalWrite", 0),
      },
    },
  ];
}

/** One bucketed capacity and IO series per disk, keyed by serial number. */
export function disksPipeline(query: HistoryQuery): Document[] {
  // The current IO entry (io[0]) whose serial matches the unwound disk.
  const io = (field: string) => ({
    $avg: toDoubleOrZero(`$_ioMatch.v.${field}`),
  });

  return [
    matchHistory(query),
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
          bucket: minuteBucket(query.intervalMinutes),
          sn: "$_diskSn",
        },
        // The daemon stores DiskInfo::disk_type under its serde name, "type".
        diskType: { $last: "$disk.disk_info.type" },
        total: { $last: "$disk.disk_info.total" },
        used: { $last: "$disk.disk_info.used" },
        rkbs: io("rkbs"),
        wkbs: io("wkbs"),
        rAwait: io("r_await"),
        wAwait: io("w_await"),
        svctm: io("svctm"),
        util: io("util"),
      },
    },
    { $sort: { "_id.bucket": 1 } },
    {
      $project: {
        _id: 0,
        timestamp: isoTimestamp("$_id.bucket"),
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
  ];
}

/** Events past this count are left out of one relogin events response. */
export const RELOGIN_EVENTS_LIMIT = 1000;

/**
 * A device's relogin events in the range, newest first. Fetches one event
 * past `limit` so the caller can tell the response was truncated.
 */
export function reloginEventsPipeline(
  query: HistoryQuery,
  limit = RELOGIN_EVENTS_LIMIT,
): Document[] {
  return [
    matchHistory(query),
    { $sort: { timestamp: -1 } },
    { $limit: limit + 1 },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        timestamp: isoTimestamp("$timestamp"),
        tag: { $ifNull: ["$tag", ""] },
        trigger: { $ifNull: ["$trigger", ""] },
        success: { $eq: ["$success", true] },
        macaddr: { $ifNull: ["$macaddr", ""] },
        error: { $ifNull: ["$error_msg", null] },
      },
    },
  ];
}
