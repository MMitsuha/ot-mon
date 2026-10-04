import { describe, expect, test } from "bun:test";
import type { Document } from "mongodb";
import type { HistoryQuery, YesterdayQuery } from "@/lib/api";
import {
  devicesPipeline,
  disksPipeline,
  hardwarePipeline,
  speedPipeline,
  yesterdayTotalPipeline,
} from "@/lib/pipelines";
import type {
  DeviceInfo,
  DiskDataPoint,
  HardwareDataPoint,
  PerDiskSeries,
  SpeedDataPoint,
  YesterdayTotal,
} from "@/lib/types";

const HISTORY: HistoryQuery = {
  deviceIp: "10.0.0.1:8080",
  hours: 6,
  intervalMinutes: 2,
  startDate: new Date("2026-07-14T06:00:00.000Z"),
};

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
const DISK_SERIES_FIELDS: Record<keyof PerDiskSeries, true> = {
  sn: true,
  diskType: true,
  total: true,
  data: true,
};
const DEVICE_FIELDS: Record<keyof DeviceInfo, true> = {
  device_ip: true,
  device_name: true,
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
  ])("%s starts with the device and range match", (_, build) => {
    expect(build(HISTORY)[0]).toEqual({
      $match: {
        device_ip: HISTORY.deviceIp,
        timestamp: { $gte: HISTORY.startDate },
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

describe("devicesPipeline", () => {
  test("projects the device list DTO fields in display order", () => {
    const pipeline = devicesPipeline();
    const [project] = stages(pipeline, "$project");
    expect(projectedFields(project)).toEqual(fieldSet(DEVICE_FIELDS));
    expect(pipeline.at(-1)).toEqual({
      $sort: { device_name: 1, device_ip: 1 },
    });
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
