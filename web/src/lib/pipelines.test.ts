import { describe, expect, test } from "bun:test";
import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import type { HistoryQuery, YesterdayQuery } from "@/lib/api";
import {
  devicesPipeline,
  disksPipeline,
  FLEET_LOOKBACK_MS,
  hardwarePipeline,
  reloginEventsPipeline,
  speedPipeline,
  yesterdayTotalPipeline,
} from "@/lib/pipelines";
import type {
  DeviceInfo,
  DiskDataPoint,
  HardwareDataPoint,
  PerDiskSeries,
  ReloginEvent,
  SpeedDataPoint,
  YesterdayTotal,
} from "@/lib/types";

const HISTORY: HistoryQuery = {
  deviceIp: "10.0.0.1:8080",
  hours: 6,
  intervalMinutes: 2,
  startDate: new Date("2026-07-14T06:00:00.000Z"),
};

const END = new Date("2026-07-14T12:00:00.000Z");

const YESTERDAY: YesterdayQuery = {
  deviceIp: "10.0.0.1",
  start: new Date("2026-07-13T00:00:00.000Z"),
  end: new Date("2026-07-14T00:00:00.000Z"),
};

// Records keyed by every DTO field, so a field added to a DTO fails to compile
// until the expected projection below lists it too.
const SPEED_FIELDS: Record<keyof SpeedDataPoint, true> = {
  timestamp: true,
  totalDownSpeed: true,
  totalUpSpeed: true,
  connectedLine: true,
  totalLine: true,
};
const HARDWARE_FIELDS: Record<keyof HardwareDataPoint, true> = {
  timestamp: true,
  cpuUsage: true,
  memUsedPercent: true,
  memTotal: true,
  memUsed: true,
  diskUsedPercent: true,
  diskTotal: true,
  diskUsed: true,
  ioMaxUtil: true,
  ioTotalReadKbs: true,
  ioTotalWriteKbs: true,
  ioPeakMaxUtil: true,
  ioPeakTotalReadKbs: true,
  ioPeakTotalWriteKbs: true,
};
const DISK_POINT_FIELDS: Record<keyof DiskDataPoint, true> = {
  timestamp: true,
  sn: true,
  total: true,
  used: true,
  rkbs: true,
  wkbs: true,
  rAwait: true,
  wAwait: true,
  svctm: true,
  util: true,
};
const DISK_SERIES_FIELDS: Record<
  keyof Omit<PerDiskSeries, "stats" | "utilContributors">,
  true
> = {
  sn: true,
  diskType: true,
  total: true,
  data: true,
};
const DEVICE_FIELDS: Record<keyof DeviceInfo, true> = {
  configured: true,
  device_ip: true,
  device_name: true,
  dry: true,
  disable: true,
  lastSample: true,
};
const RELOGIN_EVENT_FIELDS: Record<keyof ReloginEvent, true> = {
  id: true,
  timestamp: true,
  device_ip: true,
  device_name: true,
  tag: true,
  trigger: true,
  reason: true,
  success: true,
  macaddr: true,
  error: true,
};
const YESTERDAY_FIELDS: Record<keyof YesterdayTotal, true> = {
  downBytes: true,
  upBytes: true,
  sampleCount: true,
};

function stages(pipeline: Document[], operator: string): Document[] {
  return pipeline
    .filter((stage) => operator in stage)
    .map((stage) => stage[operator]);
}

function projectedFields(project: Document): Set<string> {
  return new Set(Object.keys(project).filter((field) => field !== "_id"));
}

function fieldSet(fields: object): Set<string> {
  return new Set(Object.keys(fields));
}

describe("history pipelines", () => {
  test.each([
    ["speed", speedPipeline],
    ["hardware", hardwarePipeline],
    ["disks", disksPipeline],
    ["relogin events", reloginEventsPipeline],
  ])("%s starts with the device and range match", (_, build) => {
    expect(build(HISTORY)[0]).toEqual({
      $match: {
        device_ip: HISTORY.deviceIp,
        timestamp: { $gte: HISTORY.startDate, $lt: END },
      },
    });
  });

  test("buckets speed and hardware samples by the query interval", () => {
    for (const build of [speedPipeline, hardwarePipeline]) {
      const [group] = stages(build(HISTORY), "$group");
      expect(group._id).toEqual({
        $dateTrunc: {
          date: "$timestamp",
          unit: "minute",
          binSize: HISTORY.intervalMinutes,
        },
      });
    }
  });

  test("buckets disk samples by interval and serial number", () => {
    const [bucketGroup, seriesGroup] = stages(disksPipeline(HISTORY), "$group");
    expect(bucketGroup._id).toEqual({
      bucket: {
        $dateTrunc: {
          date: "$timestamp",
          unit: "minute",
          binSize: HISTORY.intervalMinutes,
        },
      },
      sn: "$_diskSn",
    });
    expect(seriesGroup._id).toBe("$sn");
  });

  test("reads the disk type from the field the daemon writes", () => {
    const [bucketGroup] = stages(disksPipeline(HISTORY), "$group");
    expect(bucketGroup.diskType).toEqual({ $last: "$disk.disk_info.type" });
  });

  test("projects exactly the speed DTO fields", () => {
    const [project] = stages(speedPipeline(HISTORY), "$project");
    expect(projectedFields(project)).toEqual(fieldSet(SPEED_FIELDS));
    expect(project.timestamp).toEqual({
      $dateToString: { format: "%Y-%m-%dT%H:%M:%S.000Z", date: "$_id" },
    });
  });

  test("projects exactly the hardware DTO fields", () => {
    const [project] = stages(hardwarePipeline(HISTORY), "$project");
    expect(projectedFields(project)).toEqual(fieldSet(HARDWARE_FIELDS));
  });

  test("projects disk points and one series per disk", () => {
    const [point, series] = stages(disksPipeline(HISTORY), "$project");
    // diskType rides along so the per-disk group can keep the latest type.
    expect(projectedFields(point)).toEqual(
      fieldSet({ ...DISK_POINT_FIELDS, diskType: true }),
    );
    expect(projectedFields(series)).toEqual(fieldSet(DISK_SERIES_FIELDS));
  });
});

describe("fleet pipelines", () => {
  const FLEET_HISTORY: HistoryQuery = { ...HISTORY, deviceIp: ALL_DEVICES };
  const FLEET_YESTERDAY: YesterdayQuery = {
    ...YESTERDAY,
    deviceIp: ALL_DEVICES,
  };
  const seed = { $lt: ["$timestamp", HISTORY.startDate] };
  const bucket = {
    $dateTrunc: { date: "$timestamp", unit: "minute", binSize: 2 },
  };

  test("scan the fleet through the timestamp index, not every retained sample", () => {
    for (const build of [speedPipeline, hardwarePipeline, disksPipeline]) {
      const pipeline = build(FLEET_HISTORY);
      // One lookback early, so the first buckets can count devices that
      // last reported just before the range.
      expect(pipeline[0]).toEqual({
        $match: {
          timestamp: {
            $gte: new Date(HISTORY.startDate.getTime() - FLEET_LOOKBACK_MS),
            $lt: END,
          },
        },
      });
      expect(pipeline[1]).toEqual({ $match: { device_ip: { $gt: "" } } });
      // This order is what the timestamp index supplies; sorting by device_ip
      // first would force a blocking sort of the whole retention window.
      expect(pipeline[2]).toEqual({ $sort: { timestamp: 1 } });
    }

    const yesterday = yesterdayTotalPipeline(FLEET_YESTERDAY);
    expect(yesterday[0]).toEqual({
      $match: { timestamp: { $gte: YESTERDAY.start, $lt: YESTERDAY.end } },
    });
    expect(yesterday[1]).toEqual({ $match: { device_ip: { $gt: "" } } });

    expect(reloginEventsPipeline(FLEET_HISTORY)[0]).toEqual({
      $match: {
        device_ip: { $gt: "" },
        timestamp: { $gte: FLEET_HISTORY.startDate, $lt: END },
      },
    });
  });

  test("sums speed and line counts over each device's own bucket value", () => {
    const pipeline = speedPipeline(FLEET_HISTORY);
    const [perDevice, , fleetGroup] = stages(pipeline, "$group");
    expect(perDevice._id).toEqual({ bucket, device: "$device_ip", seed });
    expect(perDevice.down).toEqual({ $avg: "$totalDown" });
    expect(fleetGroup).toEqual({
      _id: "$_id.bucket",
      reported: { $max: "$reported" },
      down: { $sum: "$down" },
      up: { $sum: "$up" },
      connectedLine: { $sum: "$connectedLine" },
      totalLine: { $sum: "$totalLine" },
    });
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(SPEED_FIELDS));
  });

  test("sums every hardware field across devices", () => {
    const pipeline = hardwarePipeline(FLEET_HISTORY);
    const [perDevice, , fleetGroup] = stages(pipeline, "$group");
    expect(perDevice._id).toEqual({ bucket, device: "$device_ip", seed });
    expect(fleetGroup).toEqual({
      _id: "$_id.bucket",
      reported: { $max: "$reported" },
      cpuUsage: { $sum: "$cpuUsage" },
      memTotal: { $sum: "$memTotal" },
      memFree: { $sum: "$memFree" },
      diskTotal: { $sum: "$diskTotal" },
      diskUsed: { $sum: "$diskUsed" },
      ioMaxUtil: { $sum: "$ioMaxUtil" },
      ioTotalRead: { $sum: "$ioTotalRead" },
      ioTotalWrite: { $sum: "$ioTotalWrite" },
      ioPeakMaxUtil: { $sum: "$ioPeakMaxUtil" },
      ioPeakTotalRead: { $sum: "$ioPeakTotalRead" },
      ioPeakTotalWrite: { $sum: "$ioPeakTotalWrite" },
    });
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(HARDWARE_FIELDS));
  });

  test("sums every disk field into one series", () => {
    const pipeline = disksPipeline(FLEET_HISTORY);
    const [perDisk, , fleetGroup] = stages(pipeline, "$group");
    expect(perDisk._id).toEqual({
      bucket,
      seed,
      device: "$device_ip",
      sn: "$_diskSn",
    });
    expect(fleetGroup).toEqual({
      _id: "$_id.bucket",
      reported: { $max: "$reported" },
      total: { $sum: "$total" },
      used: { $sum: "$used" },
      rkbs: { $sum: "$rkbs" },
      wkbs: { $sum: "$wkbs" },
      rAwait: { $sum: "$rAwait" },
      wAwait: { $sum: "$wAwait" },
      svctm: { $sum: "$svctm" },
      util: { $sum: "$util" },
    });
    const [point, series] = stages(pipeline, "$project");
    expect(projectedFields(point)).toEqual(fieldSet(DISK_POINT_FIELDS));
    expect(series).toEqual({
      _id: 0,
      sn: { $literal: "All disks" },
      diskType: { $literal: "" },
      total: 1,
      data: 1,
    });
  });

  test("sums yesterday's traffic, timing each sample by its own device", () => {
    const pipeline = yesterdayTotalPipeline(FLEET_YESTERDAY);
    const [window] = stages(pipeline, "$setWindowFields");
    expect(window.partitionBy).toBe("$device_ip");
    expect(stages(pipeline, "$group")).toEqual([
      {
        _id: null,
        downBytes: { $sum: { $multiply: ["$totalDown", "$deltaSec"] } },
        upBytes: { $sum: { $multiply: ["$totalUp", "$deltaSec"] } },
        sampleCount: { $sum: 1 },
      },
    ]);
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(YESTERDAY_FIELDS));
  });

  describe("a device without a sample in a bucket", () => {
    const pipeline = speedPipeline(FLEET_HISTORY);
    const unwindAt = pipeline.findIndex((stage) => "$unwind" in stage);

    test("counts with its latest bucket within the lookback", () => {
      const covers = pipeline[unwindAt - 1].$addFields._covers.$filter;
      // Two-minute buckets: its own and the next three can start within
      // five minutes of its last sample.
      expect(covers.input.$map.input).toEqual({ $range: [0, 4] });
      expect(covers.input.$map.in).toEqual({
        $add: ["$_id.bucket", { $multiply: ["$$step", 120_000] }],
      });
      expect(covers.cond).toEqual({
        $lt: ["$$bucket", { $add: ["$lastTs", FLEET_LOOKBACK_MS] }],
      });
      const [perDevice] = stages(pipeline, "$group");
      expect(perDevice.lastTs).toEqual({ $max: "$timestamp" });
    });

    test("never outweighs the device's own samples", () => {
      expect(pipeline[unwindAt]).toEqual({
        $unwind: { path: "$_covers", includeArrayIndex: "_stepsBack" },
      });
      expect(pipeline[unwindAt + 1]).toEqual({
        $sort: { _stepsBack: 1, "_id.seed": 1 },
      });
      expect(pipeline[unwindAt + 2]).toEqual({
        $group: {
          _id: { $mergeObjects: ["$_id", { bucket: "$_covers", seed: false }] },
          reported: {
            $max: {
              $and: [{ $eq: ["$_stepsBack", 0] }, { $not: ["$_id.seed"] }],
            },
          },
          down: { $first: { $cond: ["$_id.seed", "$latest.down", "$down"] } },
          up: { $first: { $cond: ["$_id.seed", "$latest.up", "$up"] } },
          connectedLine: { $first: "$connectedLine" },
          totalLine: { $first: "$totalLine" },
        },
      });
    });

    test("never makes a bucket of its own, nor one before the range", () => {
      const fleetAt = unwindAt + 3;
      expect(pipeline[fleetAt + 1]).toEqual({
        $match: {
          reported: true,
          $expr: {
            $gte: [
              "$_id",
              {
                $dateTrunc: {
                  date: HISTORY.startDate,
                  unit: "minute",
                  binSize: 2,
                },
              },
            ],
          },
        },
      });
      expect(pipeline[fleetAt + 2]).toEqual({ $sort: { _id: 1 } });
    });
  });

  test("names the device on each fleet event", () => {
    const [project] = stages(reloginEventsPipeline(FLEET_HISTORY), "$project");
    expect(project.device_name).toEqual({ $ifNull: ["$device_name", ""] });
  });

  test("narrows fleet events to the devices in the current list", () => {
    const [match] = stages(
      reloginEventsPipeline(FLEET_HISTORY, 10, ["10.0.0.1"]),
      "$match",
    );
    expect(match).toEqual({
      device_ip: { $in: ["10.0.0.1"] },
      timestamp: { $gte: FLEET_HISTORY.startDate, $lt: END },
    });
  });
});

describe("devicesPipeline", () => {
  const pipeline = devicesPipeline("devices");

  test("projects the device list DTO fields in display order", () => {
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(DEVICE_FIELDS));
    expect(pipeline.at(-1)).toEqual({
      $sort: { device_name: 1, device_ip: 1 },
    });
  });

  test("matches device IPs with an index bound, not a type check", () => {
    // `$type` would make MongoDB read every sample instead of one per device.
    expect(pipeline[0]).toEqual({
      $match: { device_ip: { $gt: "" } },
    });
  });

  test("reports the latest dry setting, treating a missing one as false", () => {
    const [latestSample] = stages(pipeline, "$group");
    const [project] = stages(pipeline, "$project");
    expect(latestSample.dry).toEqual({ $first: "$dry" });
    expect(project.dry).toEqual({ $eq: ["$dry", true] });
  });

  test("adds the configured devices, whose settings win", () => {
    const [union] = stages(pipeline, "$unionWith");
    expect(union.coll).toBe("devices");
    const [configured] = stages(union.pipeline, "$project");
    expect(configured).toEqual({
      _id: "$device_ip",
      device_name: 1,
      dry: 1,
      disable: 1,
      configured: { $literal: true },
    });

    // Within each device the configured entry sorts first, so $first
    // prefers its name and settings over the latest sample's.
    const unionAt = pipeline.findIndex((stage) => "$unionWith" in stage);
    expect(pipeline[unionAt + 1]).toEqual({
      $sort: { _id: 1, configured: -1 },
    });
    expect(pipeline[unionAt + 2]).toEqual({
      $group: {
        _id: "$_id",
        lastSample: { $max: "$lastSample" },
        device_name: { $first: "$device_name" },
        dry: { $first: "$dry" },
        disable: { $first: "$disable" },
        configured: { $first: "$configured" },
      },
    });
  });

  test("marks a device disabled only when the device list says so", () => {
    const [project] = stages(pipeline, "$project");
    expect(project.configured).toEqual({ $eq: ["$configured", true] });
    expect(project.disable).toEqual({ $eq: ["$disable", true] });
  });
});

describe("reloginEventsPipeline", () => {
  test("returns the newest events, one past the limit", () => {
    const pipeline = reloginEventsPipeline(HISTORY, 50);
    expect(pipeline[1]).toEqual({ $sort: { timestamp: -1, _id: -1 } });
    expect(pipeline[2]).toEqual({ $limit: 51 });
  });

  test("projects exactly the relogin event DTO fields", () => {
    const [project] = stages(reloginEventsPipeline(HISTORY), "$project");
    expect(projectedFields(project)).toEqual(fieldSet(RELOGIN_EVENT_FIELDS));
    expect(project.id).toEqual({ $toString: "$_id" });
    expect(project._id).toBe(0);
    expect(project.error).toEqual({ $ifNull: ["$error_msg", null] });
    expect(project.reason).toEqual({ $ifNull: ["$reason", null] });
    expect(project.device_ip).toBe(1);
    expect(project.timestamp.$dateToString.format).toContain("%L");
  });
});

describe("yesterdayTotalPipeline", () => {
  const pipeline = yesterdayTotalPipeline(YESTERDAY);

  test("matches the half-open [start, end) range", () => {
    expect(pipeline[0]).toEqual({
      $match: {
        device_ip: YESTERDAY.deviceIp,
        timestamp: { $gte: YESTERDAY.start, $lt: YESTERDAY.end },
      },
    });
  });

  test("stops the final sample at the end boundary", () => {
    const effectiveNextTs = stages(pipeline, "$addFields").find(
      (fields) => "effectiveNextTs" in fields,
    )?.effectiveNextTs;
    const [, finalSample] = effectiveNextTs.$cond;
    expect(finalSample.$min[0]).toBe(YESTERDAY.end);
    expect(finalSample.$min[1]).toEqual({
      $dateAdd: { startDate: "$timestamp", unit: "second", amount: 60 },
    });
  });

  test("caps each sample's duration at 120 seconds", () => {
    const deltaSec = stages(pipeline, "$addFields").find(
      (fields) => "deltaSec" in fields,
    )?.deltaSec;
    expect(deltaSec.$max[0]).toBe(0);
    expect(deltaSec.$max[1].$min[0]).toBe(120);
  });

  test("projects exactly the yesterday total DTO fields", () => {
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(YESTERDAY_FIELDS));
  });
});
