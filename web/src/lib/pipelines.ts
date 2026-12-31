import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import type { HistoryQuery, YesterdayQuery } from "@/lib/api";
import {
  FLEET_LOOKBACK_MS,
  isoTimestamp,
  maxOfEntries,
  minuteBucket,
  objectToArrayOrEmpty,
  roundedPercent,
  roundOrZero,
  sumOfEntries,
  toDoubleOrNull,
  toDoubleOrZero,
} from "@/lib/mongo-aggregation";
import { distributionStages, rangeEnd } from "@/lib/range-statistics";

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
export { FLEET_LOOKBACK_MS };

/**
 * Non-empty string IPs: `$gt` matches only its own type while staying an index
 * bound, unlike `$type`, so MongoDB avoids scanning every retained sample.
 */
const ANY_DEVICE = { $gt: "" } as const;

/**
 * Keep the fleet timestamp match separate so the TTL index bounds the scan.
 * A combined match can favor the device-first index and scan all history.
 */
function sampleMatches(
  deviceIp: string,
  timestamp: { $gte: Date; $lt: Date },
): Document[] {
  if (deviceIp === ALL_DEVICES) {
    return [{ $match: { timestamp } }, { $match: { device_ip: ANY_DEVICE } }];
  }
  return [{ $match: { device_ip: deviceIp, timestamp } }];
}

/** Include recent fleet samples before the range to seed the first bucket. */
function historyStages(query: HistoryQuery): Document[] {
  const { deviceIp, startDate } = query;
  const since =
    deviceIp === ALL_DEVICES
      ? new Date(startDate.getTime() - FLEET_LOOKBACK_MS)
      : startDate;
  return [
    ...sampleMatches(deviceIp, { $gte: since, $lt: rangeEnd(query) }),
    { $sort: { timestamp: 1 } },
  ];
}

/**
 * Sum one value per device or disk per bucket, including percentage fields.
 * Each member contributes once regardless of how often it was sampled.
 *
 * A member with no sample in a bucket counts with its most recent earlier
 * bucket, if its last sample there is less than FLEET_LOOKBACK_MS before
 * this bucket starts. Only buckets in the range that some member reported in
 * are kept, so carried values never extend the series past the newest sample
 * or across an outage of the whole fleet.
 */
function fleetBucketStages(
  query: HistoryQuery,
  member: Document,
  perMember: Record<string, Document>,
  nullable: string[] = [],
): Document[] {
  const fields = Object.keys(perMember);
  const bucketMs = query.intervalMinutes * 60_000;
  // Keep pre-range seeds apart even when the cutoff splits a bucket. A seed
  // may fill another device's gap, but never produces a point on its own.
  const latest: Document = {};
  const preferred: Document = {};
  for (const [field, accumulator] of Object.entries(perMember)) {
    if ("$avg" in accumulator) {
      latest[field] = accumulator.$avg;
      preferred[field] = {
        $first: { $cond: ["$_id.seed", "$latest." + field, "$" + field] },
      };
    } else {
      preferred[field] = { $first: "$" + field };
    }
  }

  return [
    {
      $group: {
        _id: {
          bucket: minuteBucket(query.intervalMinutes),
          ...member,
          seed: { $lt: ["$timestamp", query.startDate] },
        },
        ...perMember,
        latest: { $last: latest },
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
    { $sort: { _stepsBack: 1, "_id.seed": 1 } },
    {
      $group: {
        _id: { $mergeObjects: ["$_id", { bucket: "$_covers", seed: false }] },
        reported: {
          $max: {
            $and: [{ $eq: ["$_stepsBack", 0] }, { $not: ["$_id.seed"] }],
          },
        },
        ...preferred,
      },
    },
    {
      $group: {
        _id: "$_id.bucket",
        reported: { $max: "$reported" },
        ...Object.fromEntries(
          fields.map((field) => [field, { $sum: "$" + field }]),
        ),
        ...presenceFlags(nullable),
        ...(nullable.includes("util") && {
          utilContributors: { $sum: { $cond: [{ $isNumber: "$util" }, 1, 0] } },
        }),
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
    ...restoreNulls(nullable),
    { $sort: { _id: 1 } },
  ];
}

/** MongoDB $sum returns zero even if every reading is missing. */
function presenceFlags(fields: string[]) {
  return Object.fromEntries(
    fields.map((field) => [
      field + "Seen",
      { $max: { $isNumber: "$" + field } },
    ]),
  );
}

function restoreNulls(fields: string[]): Document[] {
  return fields.length
    ? [
        {
          $set: Object.fromEntries(
            fields.map((field) => [
              field,
              { $cond: ["$" + field + "Seen", "$" + field, null] },
            ]),
          ),
        },
      ]
    : [];
}

/** Speed and hardware use the same per-device fields in both views. */
function deviceBucketStages(
  query: HistoryQuery,
  fields: Record<string, Document>,
  nullable: string[] = [],
): Document[] {
  if (query.deviceIp === ALL_DEVICES) {
    return fleetBucketStages(query, { device: "$device_ip" }, fields, nullable);
  }
  return [
    { $group: { _id: minuteBucket(query.intervalMinutes), ...fields } },
    { $sort: { _id: 1 } },
  ];
}

/** Totals the per-line speeds of each pppoe_status sample. */
const ADD_LINE_SPEED_TOTALS: Document = {
  $addFields: {
    totalDown: { $sum: "$multidial.downspeed" },
    totalUp: { $sum: "$multidial.upspeed" },
  },
};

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
    { $match: { device_ip: ANY_DEVICE } },
    // This order matches the daemon's compound index and makes $first
    // deterministic without globally sorting every retained sample.
    { $sort: { device_ip: 1, timestamp: -1 } },
    {
      $group: {
        _id: "$device_ip",
        lastSample: { $first: "$timestamp" },
        device_name: { $first: "$device_name" },
        dry: { $first: "$dry" },
      },
    },
    {
      $unionWith: {
        coll: devicesCollection,
        pipeline: [
          { $match: { device_ip: ANY_DEVICE } },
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
        lastSample: { $max: "$lastSample" },
        device_name: { $first: "$device_name" },
        dry: { $first: "$dry" },
        disable: { $first: "$disable" },
        configured: { $first: "$configured" },
      },
    },
    {
      $project: {
        _id: 0,
        device_ip: "$_id",
        lastSample: isoTimestamp("$lastSample"),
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
        configured: { $eq: ["$configured", true] },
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

export function speedPipeline(query: HistoryQuery): Document[] {
  return [
    ...historyStages(query),
    ADD_LINE_SPEED_TOTALS,
    ...speedPoints(query),
  ];
}

function speedPoints(query: HistoryQuery): Document[] {
  return [
    ...deviceBucketStages(query, SPEED_BUCKET_FIELDS),
    {
      $project: {
        _id: 0,
        timestamp: isoTimestamp("$_id"),
        totalDownSpeed: { $round: ["$down", 0] },
        totalUpSpeed: { $round: ["$up", 0] },
        connectedLine: 1,
        totalLine: 1,
      },
    },
  ];
}

/** Share the indexed scan between chart points, raw statistics and byte totals. */
export function speedDetailsPipeline(query: HistoryQuery): Document[] {
  const { deviceIp, startDate: start } = query;
  const end = rangeEnd(query);
  return [
    ...historyStages(query),
    {
      $project: {
        _id: 0,
        timestamp: 1,
        device_ip: 1,
        connectedline: 1,
        totalline: 1,
        down: { $sum: "$multidial.downspeed" },
        up: { $sum: "$multidial.upspeed" },
      },
    },
    {
      $facet: {
        points: [
          { $set: { totalDown: "$down", totalUp: "$up" } },
          ...speedPoints(query),
        ],
        stats: distributionStages(query, ["down", "up"]),
        members: [
          { $match: { timestamp: { $gte: start, $lt: end } } },
          ...trafficDurationStages({ deviceIp, start, end }),
          {
            $group: {
              _id: "$device_ip",
              seconds: { $sum: "$deltaSec" },
              downBytes: { $sum: { $multiply: ["$down", "$deltaSec"] } },
              upBytes: { $sum: { $multiply: ["$up", "$deltaSec"] } },
              connected: { $sum: "$connectedline" },
              total: { $sum: "$totalline" },
              last: { $max: "$timestamp" },
              current: {
                $top: {
                  sortBy: { timestamp: -1 },
                  output: {
                    down: "$down",
                    up: "$up",
                    connected: { $ifNull: ["$connectedline", 0] },
                    total: { $ifNull: ["$totalline", 0] },
                  },
                },
              },
            },
          },
        ],
      },
    },
  ];
}

/** How long each sample's speed counts, for one device or every device. */
export function trafficDurationStages(query: YesterdayQuery): Document[] {
  return [
    {
      $setWindowFields: {
        ...(query.deviceIp === ALL_DEVICES
          ? { partitionBy: "$device_ip" }
          : {}),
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
  return [
    ...sampleMatches(query.deviceIp, { $gte: query.start, $lt: query.end }),
    ADD_LINE_SPEED_TOTALS,
    ...trafficDurationStages(query),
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
function hardwareSampleStages(nullable = false): Document[] {
  const read = nullable ? toDoubleOrNull : toDoubleOrZero;
  return [
    {
      $addFields: {
        // use current usage
        cpuUsage: read({ $arrayElemAt: ["$cpu.usage", 0] }),
        memTotal: {
          $ifNull: [{ $arrayElemAt: ["$mem.total", 0] }, 0],
        },
        memFree: read({ $arrayElemAt: ["$mem.available", 0] }),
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

function hardwareProjection(nullable: boolean): Document {
  const memUsed = nullable
    ? "$memUsed"
    : { $subtract: ["$memTotal", "$memFree"] };
  return {
    _id: 0,
    timestamp: isoTimestamp("$_id"),
    cpuUsage: { $round: ["$cpuUsage", 1] },
    memTotal: nullable ? { $ifNull: ["$memTotal", 0] } : 1,
    memUsed: { $round: [memUsed, 0] },
    memUsedPercent: roundedPercent(memUsed, "$memTotal"),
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

export function hardwarePipeline(query: HistoryQuery): Document[] {
  return [
    ...historyStages(query),
    ...hardwareSampleStages(),
    ...hardwarePoints(query),
  ];
}

function hardwarePoints(query: HistoryQuery, nullable = false): Document[] {
  const fields = nullable
    ? {
        ...HARDWARE_BUCKET_FIELDS,
        memTotal: { $avg: "$memTotal" },
        memUsed: { $avg: "$memUsed" },
      }
    : HARDWARE_BUCKET_FIELDS;
  return [
    ...deviceBucketStages(
      query,
      fields,
      nullable ? ["cpuUsage", "memUsed"] : [],
    ),
    { $project: hardwareProjection(nullable) },
  ];
}

export function hardwareDetailsPipeline(
  query: HistoryQuery,
  monitored?: string[],
): Document[] {
  const hasMemory = {
    $and: [
      { $gt: ["$memTotal", 0] },
      { $isNumber: "$memFree" },
      { $gte: ["$memFree", 0] },
      { $lte: ["$memFree", "$memTotal"] },
    ],
  };
  const nullable = ["cpuUsage", "memUsed"];
  return [
    ...historyStages(query),
    ...hardwareSampleStages(true),
    {
      $project: {
        _id: 0,
        timestamp: 1,
        device_ip: 1,
        memTotal: { $cond: [hasMemory, "$memTotal", null] },
        memUsed: {
          $cond: [hasMemory, { $subtract: ["$memTotal", "$memFree"] }, null],
        },
        cpuUsage: 1,
        diskTotal: 1,
        diskUsed: 1,
        ioMaxUtil: 1,
        ioTotalRead: 1,
        ioTotalWrite: 1,
        ioPeakMaxUtil: 1,
        ioPeakTotalRead: 1,
        ioPeakTotalWrite: 1,
      },
    },
    {
      $facet: {
        points: hardwarePoints(query, true),
        stats: distributionStages(query, nullable, { nullable: true }),
        current: [
          {
            $match: {
              ...(monitored && { device_ip: { $in: monitored } }),
              timestamp: {
                $gt: new Date(rangeEnd(query).getTime() - FLEET_LOOKBACK_MS),
              },
            },
          },
          {
            $group: {
              _id: "$device_ip",
              cpuUsage: { $last: "$cpuUsage" },
              memUsed: { $last: "$memUsed" },
              memTotal: { $last: "$memTotal" },
            },
          },
          {
            $group: {
              _id: null,
              cpuUsage: { $sum: "$cpuUsage" },
              cpuDevices: {
                $sum: { $cond: [{ $isNumber: "$cpuUsage" }, 1, 0] },
              },
              memUsed: { $sum: "$memUsed" },
              memTotal: { $sum: "$memTotal" },
              ...presenceFlags(nullable),
            },
          },
          ...restoreNulls(nullable),
          {
            $project: {
              _id: 0,
              memTotal: 1,
              cpuUsage: 1,
              memUsed: 1,
              cpuDevices: 1,
            },
          },
        ],
      },
    },
  ];
}

/** One series per disk serial number, or one summed series for the fleet. */
export function disksPipeline(query: HistoryQuery): Document[] {
  return [...diskSamples(query), ...diskPoints(query)];
}

const DISK_IO_FIELDS = {
  rkbs: "rkbs",
  wkbs: "wkbs",
  rAwait: "r_await",
  wAwait: "w_await",
  svctm: "svctm",
  util: "util",
} as const;

function diskSamples(query: HistoryQuery): Document[] {
  const ioDevices = objectToArrayOrEmpty({ $arrayElemAt: ["$io", 0] });
  return [
    ...historyStages(query),
    { $unwind: "$disk.disk_info" },
    {
      $addFields: {
        _diskSn: "$disk.disk_info.sn",
        _ioMatch: {
          $arrayElemAt: [
            {
              $filter: {
                input: ioDevices,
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
}

export function disksDetailsPipeline(query: HistoryQuery): Document[] {
  const fields = Object.entries(DISK_IO_FIELDS);
  return [
    ...diskSamples(query),
    {
      $facet: {
        points: diskPoints(query, true),
        stats: [
          {
            $project: {
              _id: 0,
              timestamp: 1,
              device_ip: 1,
              sn: "$_diskSn",
              ...Object.fromEntries(
                fields.map(([key, field]) => [
                  key,
                  toDoubleOrNull(`$_ioMatch.v.${field}`),
                ]),
              ),
            },
          },
          ...distributionStages(query, Object.keys(DISK_IO_FIELDS), {
            disks: true,
            nullable: true,
          }),
        ],
      },
    },
  ];
}

function diskPoints(query: HistoryQuery, nullable = false): Document[] {
  // The current IO entry (io[0]) whose serial matches the unwound disk.
  const read = nullable ? toDoubleOrNull : toDoubleOrZero;
  const io = (field: string) => ({
    $avg: read(`$_ioMatch.v.${field}`),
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

  const metrics = {
    total: 1,
    used: 1,
    rkbs: { $round: ["$rkbs", 1] },
    wkbs: { $round: ["$wkbs", 1] },
    rAwait: { $round: ["$rAwait", 1] },
    wAwait: { $round: ["$wAwait", 1] },
    svctm: { $round: ["$svctm", 1] },
    util: { $round: ["$util", 1] },
  };

  // Both views retain the last capacity and the complete ordered point set.
  const series = {
    total: { $last: "$total" },
    data: { $push: "$$ROOT" },
  };
  if (query.deviceIp === ALL_DEVICES) {
    const sn = { $literal: "All disks" };
    return [
      ...fleetBucketStages(
        query,
        { device: "$device_ip", sn: "$_diskSn" },
        bucketFields,
        nullable ? Object.keys(DISK_IO_FIELDS) : [],
      ),
      {
        $project: {
          _id: 0,
          timestamp: isoTimestamp("$_id"),
          sn,
          ...metrics,
          ...(nullable && { utilContributors: 1 }),
        },
      },
      {
        $group: {
          _id: null,
          ...series,
          ...(nullable && { utilContributors: { $last: "$utilContributors" } }),
        },
      },
      {
        $project: {
          _id: 0,
          sn,
          diskType: { $literal: "" },
          total: 1,
          data: 1,
          ...(nullable && { utilContributors: 1 }),
        },
      },
    ];
  }

  return [
    {
      $group: {
        _id: { bucket: minuteBucket(query.intervalMinutes), sn: "$_diskSn" },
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
        ...metrics,
      },
    },
    { $group: { _id: "$sn", diskType: { $last: "$diskType" }, ...series } },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, sn: "$_id", diskType: 1, total: 1, data: 1 } },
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
  offset = 0,
): Document[] {
  return [
    {
      $match: {
        device_ip: deviceIps
          ? { $in: [...deviceIps] }
          : query.deviceIp === ALL_DEVICES
            ? ANY_DEVICE
            : query.deviceIp,
        timestamp: { $gte: query.startDate, $lt: rangeEnd(query) },
      },
    },
    { $sort: { timestamp: -1, _id: -1 } },
    ...(offset ? [{ $skip: offset }] : []),
    { $limit: limit + 1 },
    {
      $project: {
        _id: 0,
        id: { $toString: "$_id" },
        // Preserve the event instant for navigation, unlike rounded chart ticks.
        timestamp: {
          $dateToString: {
            date: "$timestamp",
            format: "%Y-%m-%dT%H:%M:%S.%LZ",
          },
        },
        device_ip: 1,
        device_name: { $ifNull: ["$device_name", ""] },
        tag: { $ifNull: ["$tag", ""] },
        trigger: { $ifNull: ["$trigger", ""] },
        reason: { $ifNull: ["$reason", null] },
        success: { $eq: ["$success", true] },
        macaddr: { $ifNull: ["$macaddr", ""] },
        error: { $ifNull: ["$error_msg", null] },
      },
    },
  ];
}
