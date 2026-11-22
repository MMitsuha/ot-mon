import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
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

/**
 * How long a device's newest sample keeps counting toward a fleet total in
 * later buckets. The daemon polls the devices one after another, and a round
 * can take longer than a bucket, so a device that is still reporting often
 * has no sample in some bucket, or none yet in the newest one; leaving it out
 * would read as a drop in the total. Five minutes is also how old the
 * dashboard lets line status get before it calls it stale.
 */
export const FLEET_LOOKBACK_MS = 5 * 60_000;

/** The device bound of a query, or every device for the fleet view. */
function deviceMatch(deviceIp: string) {
  return deviceIp === ALL_DEVICES ? { $gt: "" } : deviceIp;
}

function matchHistory({ deviceIp, startDate }: HistoryQuery) {
  return {
    $match: {
      device_ip: deviceMatch(deviceIp),
      timestamp: { $gte: startDate },
    },
  };
}

/**
 * Fleet samples, in two matches on purpose: the timestamp TTL index bounds
 * the scan and supplies the order, while the device filter removes malformed
 * records. Combining them lets the planner choose the leading (device_ip,
 * timestamp) index instead, which scans every retained sample and needs a
 * blocking sort before the groups can take $last. The scan starts one
 * lookback before the range, so the first buckets can count devices that
 * last reported just before it.
 */
function fleetHistoryStages(query: HistoryQuery): Document[] {
  const since = new Date(query.startDate.getTime() - FLEET_LOOKBACK_MS);
  return [
    { $match: { timestamp: { $gte: since } } },
    { $match: { device_ip: { $gt: "" } } },
    { $sort: { timestamp: 1 } },
  ];
}

/** How a fleet bucket combines its members' values. */
type FleetCombine = "$sum" | "$avg";

/**
 * Turns fleet samples into one document per bucket. Each member, a device or
 * one of its disks, first gets one value per field and bucket from
 * `perMember`; `combine` then joins the members' values, so a total counts
 * each member once however many samples it has in the bucket.
 *
 * A member with no sample in a bucket counts with its most recent earlier
 * bucket, if its last sample there is less than FLEET_LOOKBACK_MS before
 * this bucket starts. Only buckets in the range that some member reported in
 * are kept, so carried values never extend the series past the newest sample
 * or across an outage of the whole fleet.
 */
function fleetBucketStages<Field extends string>(
  query: HistoryQuery,
  member: Document,
  perMember: Record<Field, Document>,
  combine: Record<Field, FleetCombine>,
): Document[] {
  const fields = Object.keys(perMember) as Field[];
  const each = (accumulator: (field: Field) => Document) =>
    Object.fromEntries(fields.map((field) => [field, accumulator(field)]));
  const bucketMs = query.intervalMinutes * 60_000;

  return [
    {
      $group: {
        _id: { bucket: minuteBucket(query.intervalMinutes), ...member },
        ...perMember,
        lastTs: { $max: "$timestamp" },
      },
    },
    {
      $addFields: {
        // This bucket, and each later one that starts within the lookback of
        // the member's last sample here.
        _covers: {
          $filter: {
            input: {
              $map: {
                input: {
                  $range: [0, Math.ceil(FLEET_LOOKBACK_MS / bucketMs) + 1],
                },
                as: "step",
                in: {
                  $add: ["$_id.bucket", { $multiply: ["$$step", bucketMs] }],
                },
              },
            },
            as: "bucket",
            cond: {
              $lt: ["$$bucket", { $add: ["$lastTs", FLEET_LOOKBACK_MS] }],
            },
          },
        },
      },
    },
    { $unwind: { path: "$_covers", includeArrayIndex: "_stepsBack" } },
    // A member's own bucket sorts first, then its most recent earlier one.
    { $sort: { _stepsBack: 1 } },
    {
      $group: {
        _id: { $mergeObjects: ["$_id", { bucket: "$_covers" }] },
        reported: { $max: { $eq: ["$_stepsBack", 0] } },
        ...each((field) => ({ $first: `$${field}` })),
      },
    },
    {
      $group: {
        _id: "$_id.bucket",
        reported: { $max: "$reported" },
        ...each((field) => ({ [combine[field]]: `$${field}` })),
      },
    },
    {
      $match: {
        reported: true,
        $expr: {
          $gte: ["$_id", minuteBucket(query.intervalMinutes, query.startDate)],
        },
      },
    },
    { $sort: { _id: 1 } },
  ];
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

/** One bucket of a device's speed samples: mean speeds, latest line counts. */
const SPEED_BUCKET_FIELDS = {
  down: { $avg: "$totalDown" },
  up: { $avg: "$totalUp" },
  connectedLine: { $last: "$connectedline" },
  totalLine: { $last: "$totalline" },
};

/** The speed DTO projection shared by one device and the fleet total. */
function speedProjection() {
  return {
    _id: 0,
    timestamp: isoTimestamp("$_id"),
    totalDownSpeed: { $round: ["$down", 0] },
    totalUpSpeed: { $round: ["$up", 0] },
    connectedLine: 1,
    totalLine: 1,
  };
}

/**
 * Bucketed average download/upload speed and the latest line counts. With
 * `deviceIp = all`, each bucket adds up the devices' own bucket values: the
 * fleet's combined speed and its connected and total lines.
 */
export function speedPipeline(query: HistoryQuery): Document[] {
  if (query.deviceIp === ALL_DEVICES) {
    return [
      ...fleetHistoryStages(query),
      addLineSpeedTotals(),
      ...fleetBucketStages(
        query,
        { device: "$device_ip" },
        SPEED_BUCKET_FIELDS,
        {
          down: "$sum",
          up: "$sum",
          connectedLine: "$sum",
          totalLine: "$sum",
        },
      ),
      { $project: speedProjection() },
    ];
  }

  return [
    matchHistory(query),
    { $sort: { timestamp: 1 } },
    addLineSpeedTotals(),
    {
      $group: {
        _id: minuteBucket(query.intervalMinutes),
        ...SPEED_BUCKET_FIELDS,
      },
    },
    { $sort: { _id: 1 } },
    { $project: speedProjection() },
  ];
}

/** How long each sample's speed counts, for one device or every device. */
function trafficDurationStages(
  query: YesterdayQuery,
  fleet: boolean,
): Document[] {
  return [
    {
      $setWindowFields: {
        ...(fleet ? { partitionBy: "$device_ip" } : {}),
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
  ];
}

/**
 * Traffic estimate for [start, end): each sampled speed times its duration.
 * With `deviceIp = all`, each sample lasts until its own device's next one,
 * and the result is the fleet's total traffic.
 */
export function yesterdayTotalPipeline(query: YesterdayQuery): Document[] {
  const range = { $gte: query.start, $lt: query.end };
  const fleet = query.deviceIp === ALL_DEVICES;
  const match = fleet
    ? [
        // Separate matches, as in fleetHistoryStages, so the timestamp
        // index bounds the scan instead of the leading device_ip index.
        { $match: { timestamp: range } },
        { $match: { device_ip: { $gt: "" } } },
      ]
    : [{ $match: { device_ip: query.deviceIp, timestamp: range } }];

  return [
    ...match,
    addLineSpeedTotals(),
    ...trafficDurationStages(query, fleet),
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

/** Per-sample CPU, memory, disk, and IO expressions. */
function hardwareSampleStages(): Document[] {
  return [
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
  ];
}

/** One bucket of a device's hardware samples. */
const HARDWARE_BUCKET_FIELDS = {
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
};

/**
 * How the fleet combines its devices' hardware. Every field adds up, so the
 * percentages are totals of the per-device percentages rather than a
 * normalized fleet percentage.
 */
const HARDWARE_FLEET_COMBINE = {
  cpuUsage: "$sum",
  memTotal: "$sum",
  memFree: "$sum",
  diskTotal: "$sum",
  diskUsed: "$sum",
  ioMaxUtil: "$sum",
  ioTotalRead: "$sum",
  ioTotalWrite: "$sum",
  ioPeakMaxUtil: "$sum",
  ioPeakTotalRead: "$sum",
  ioPeakTotalWrite: "$sum",
} as const;

/** The hardware DTO projection shared by one device and the fleet total. */
function hardwareProjection(): Document {
  return {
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
  };
}

/**
 * Bucketed CPU, memory, aggregate disk capacity, and IO. With
 * `deviceIp = all`, each bucket combines the devices' own bucket values as
 * HARDWARE_FLEET_COMBINE says.
 */
export function hardwarePipeline(query: HistoryQuery): Document[] {
  if (query.deviceIp === ALL_DEVICES) {
    return [
      ...fleetHistoryStages(query),
      ...hardwareSampleStages(),
      ...fleetBucketStages(
        query,
        { device: "$device_ip" },
        HARDWARE_BUCKET_FIELDS,
        HARDWARE_FLEET_COMBINE,
      ),
      { $project: hardwareProjection() },
    ];
  }

  return [
    matchHistory(query),
    { $sort: { timestamp: 1 } },
    ...hardwareSampleStages(),
    {
      $group: {
        _id: minuteBucket(query.intervalMinutes),
        ...HARDWARE_BUCKET_FIELDS,
      },
    },
    { $sort: { _id: 1 } },
    { $project: hardwareProjection() },
  ];
}

/**
 * One bucketed capacity and IO series per disk, keyed by serial number. With
 * `deviceIp = all`, one series covers the disks of every device: their
 * capacity and throughput add up, and their waits and utilization are the
 * mean disk's.
 */
export function disksPipeline(query: HistoryQuery): Document[] {
  // The current IO entry (io[0]) whose serial matches the unwound disk.
  const io = (field: string) => ({
    $avg: toDoubleOrZero(`$_ioMatch.v.${field}`),
  });
  // One bucket of a disk's samples.
  const bucketFields = {
    total: { $last: "$disk.disk_info.total" },
    used: { $last: "$disk.disk_info.used" },
    rkbs: io("rkbs"),
    wkbs: io("wkbs"),
    rAwait: io("r_await"),
    wAwait: io("w_await"),
    svctm: io("svctm"),
    util: io("util"),
  };
  const fleet = query.deviceIp === ALL_DEVICES;

  const base = [
    ...(fleet
      ? fleetHistoryStages(query)
      : [matchHistory(query), { $sort: { timestamp: 1 } }]),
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
  ];

  if (fleet) {
    return [
      ...base,
      ...fleetBucketStages(
        query,
        { device: "$device_ip", sn: "$_diskSn" },
        bucketFields,
        {
          total: "$sum",
          used: "$sum",
          rkbs: "$sum",
          wkbs: "$sum",
          rAwait: "$sum",
          wAwait: "$sum",
          svctm: "$sum",
          util: "$sum",
        },
      ),
      {
        $project: {
          _id: 0,
          timestamp: isoTimestamp("$_id"),
          sn: { $literal: "All disks" },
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
      {
        $group: {
          _id: null,
          total: { $last: "$total" },
          data: { $push: "$$ROOT" },
        },
      },
      {
        $project: {
          _id: 0,
          sn: { $literal: "All disks" },
          diskType: { $literal: "" },
          total: 1,
          data: 1,
        },
      },
    ];
  }

  return [
    ...base,
    // Group by time bucket + SN
    {
      $group: {
        _id: {
          bucket: minuteBucket(query.intervalMinutes),
          sn: "$_diskSn",
        },
        // The daemon stores DiskInfo::disk_type under its serde name, "type".
        diskType: { $last: "$disk.disk_info.type" },
        ...bucketFields,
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
 * Relogin events in the range, newest first. With `deviceIp = all` the
 * response interleaves every device, and each event names its device;
 * `deviceIps` narrows that view to the devices currently in the list.
 * Fetches one event past `limit` so the caller can tell the response was
 * truncated.
 */
export function reloginEventsPipeline(
  query: HistoryQuery,
  limit = RELOGIN_EVENTS_LIMIT,
  deviceIps?: readonly string[],
): Document[] {
  return [
    {
      $match: {
        device_ip: deviceIps
          ? { $in: [...deviceIps] }
          : deviceMatch(query.deviceIp),
        timestamp: { $gte: query.startDate },
      },
    },
    { $sort: { timestamp: -1 } },
    { $limit: limit + 1 },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        timestamp: isoTimestamp("$timestamp"),
        device_name: { $ifNull: ["$device_name", ""] },
        tag: { $ifNull: ["$tag", ""] },
        trigger: { $ifNull: ["$trigger", ""] },
        success: { $eq: ["$success", true] },
        macaddr: { $ifNull: ["$macaddr", ""] },
        error: { $ifNull: ["$error_msg", null] },
      },
    },
  ];
}
