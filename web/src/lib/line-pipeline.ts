import type { Document } from "mongodb";
import { ALL_DEVICES } from "@/lib/all-devices";
import {
  type ApiQueryResult,
  parseHistoryQuery,
  type YesterdayQuery,
} from "@/lib/api";
import { isoTimestamp, minuteBucket } from "@/lib/mongo-aggregation";
import { trafficDurationStages } from "@/lib/pipelines";

interface LinesQuery extends YesterdayQuery {
  intervalMinutes: number;
  line: string | null;
}

const LINE_TAG = /^[^\p{Cc}]{1,128}$/u;

export function parseLinesQuery(
  params: URLSearchParams,
  now = Date.now(),
): ApiQueryResult<LinesQuery> {
  const history = parseHistoryQuery(params, now);
  if (!history.ok) return history;
  const { deviceIp, startDate, intervalMinutes } = history.value;
  if (deviceIp === ALL_DEVICES || params.getAll("device").length !== 1) {
    return { ok: false, error: "a single device is required" };
  }
  if (params.getAll("hours").length > 1) {
    return { ok: false, error: "only one time range is allowed" };
  }
  const line = params.get("line");
  if (
    params.getAll("line").length > 1 ||
    (line !== null && (!line.trim() || !LINE_TAG.test(line)))
  ) {
    return { ok: false, error: "invalid line tag" };
  }
  return {
    ok: true,
    value: {
      deviceIp,
      start: startDate,
      end: new Date(now),
      intervalMinutes,
      line,
    },
  };
}

function rangeMatch({ deviceIp, start, end }: LinesQuery) {
  return {
    $match: { device_ip: deviceIp, timestamp: { $gte: start, $lt: end } },
  };
}

function stringOrEmpty(input: string) {
  return { $cond: [{ $eq: [{ $type: input }, "string"] }, input, ""] };
}

/** Match the daemon's line_key for both firmware variants and older records. */
function lineTag(prefix: string) {
  const id = prefix + "lineid";
  return {
    $let: {
      vars: { tag: stringOrEmpty(prefix + "tag") },
      in: {
        $cond: [
          {
            $and: [
              { $ne: [{ $trim: { input: "$$tag" } }, ""] },
              { $regexMatch: { input: "$$tag", regex: LINE_TAG.source } },
            ],
          },
          "$$tag",
          {
            $cond: [
              { $isNumber: id },
              { $concat: ["line", { $toString: id }] },
              null,
            ],
          },
        ],
      },
    },
  };
}

const DIALS = { $cond: [{ $isArray: "$multidial" }, "$multidial", []] };

function speed(input: string) {
  return {
    $cond: [
      {
        $and: [
          { $isNumber: input },
          { $gte: [input, 0] },
          { $lte: [input, Number.MAX_VALUE] },
        ],
      },
      { $toDouble: input },
      null,
    ],
  };
}

/** A selected line's mean speeds, with nulls when only the device reported. */
export function lineHistoryPipeline(
  query: LinesQuery,
  tag: string,
): Document[] {
  return [
    rangeMatch(query),
    {
      $project: {
        timestamp: 1,
        line: {
          $arrayElemAt: [
            {
              $filter: {
                input: DIALS,
                as: "dial",
                cond: { $eq: [lineTag("$$dial."), { $literal: tag }] },
              },
            },
            -1,
          ],
        },
      },
    },
    {
      $group: {
        _id: minuteBucket(query.intervalMinutes),
        down: { $avg: speed("$line.downspeed") },
        up: { $avg: speed("$line.upspeed") },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        timestamp: isoTimestamp("$_id"),
        down: { $round: ["$down", 0] },
        up: { $round: ["$up", 0] },
      },
    },
  ];
}

const LINE_STATUS = {
  $let: {
    vars: {
      status: {
        $toLower: { $trim: { input: stringOrEmpty("$$dial.status") } },
      },
    },
    in: {
      $cond: [
        {
          $in: [
            "$$status",
            ["connected", "connecting", "disconnected", "offline"],
          ],
        },
        "$$status",
        "unknown",
      ],
    },
  },
};

// Collapse duplicate tags within one snapshot (last value wins), so neither
// coverage nor online counts can exceed the number of device samples.
const READINGS = {
  $objectToArray: {
    $arrayToObject: {
      $filter: {
        input: {
          $map: {
            input: DIALS,
            as: "dial",
            in: {
              k: lineTag("$$dial."),
              v: {
                status: LINE_STATUS,
                down: speed("$$dial.downspeed"),
                up: speed("$$dial.upspeed"),
              },
            },
          },
        },
        cond: { $ne: ["$$this.k", null] },
      },
    },
  },
};

function countIf(condition: Document) {
  return { $sum: { $cond: [condition, 1, 0] } };
}

/**
 * One result per tag, including a null tag for device presence. Each array
 * holds at most one entry per time bucket, even over the full 30 days.
 */
export function lineSamplesPipeline(query: LinesQuery): Document[] {
  const status = "$reading.v.status";
  const down = "$reading.v.down";
  const up = "$reading.v.up";
  return [
    rangeMatch(query),
    // Time each device poll before expanding its lines.
    ...trafficDurationStages(query),
    {
      $project: {
        timestamp: 1,
        deltaSec: 1,
        reading: { $concatArrays: [READINGS, [{ k: null, v: null }]] },
      },
    },
    { $unwind: "$reading" },
    {
      $group: {
        _id: { tag: "$reading.k", bucket: minuteBucket(query.intervalMinutes) },
        seen: { $sum: 1 },
        connected: countIf({ $eq: [status, "connected"] }),
        connecting: countIf({ $eq: [status, "connecting"] }),
        offline: countIf({ $in: [status, ["disconnected", "offline"]] }),
        latest: {
          $top: {
            sortBy: { timestamp: -1, _id: -1 },
            output: {
              id: { $toString: "$_id" },
              timestamp: "$timestamp",
              value: "$reading.v",
            },
          },
        },
        downBytes: { $sum: { $multiply: [down, "$deltaSec"] } },
        upBytes: { $sum: { $multiply: [up, "$deltaSec"] } },
        sumDown: { $sum: down },
        sumUp: { $sum: up },
        countDown: countIf({ $isNumber: down }),
        countUp: countIf({ $isNumber: up }),
        peakDown: { $max: down },
        peakUp: { $max: up },
      },
    },
    { $sort: { "_id.bucket": 1 } },
    {
      $group: {
        _id: "$_id.tag",
        latest: { $last: "$latest" },
        downBytes: { $sum: "$downBytes" },
        upBytes: { $sum: "$upBytes" },
        sumDown: { $sum: "$sumDown" },
        sumUp: { $sum: "$sumUp" },
        countDown: { $sum: "$countDown" },
        countUp: { $sum: "$countUp" },
        peakDown: { $max: "$peakDown" },
        peakUp: { $max: "$peakUp" },
        buckets: {
          $push: {
            timestamp: isoTimestamp("$_id.bucket"),
            seen: "$seen",
            connected: "$connected",
            connecting: "$connecting",
            offline: "$offline",
          },
        },
      },
    },
  ];
}

/** Count all attempts, including failures and events between device polls. */
export function lineReloginsPipeline(query: LinesQuery): Document[] {
  return [
    rangeMatch(query),
    { $project: { timestamp: 1, tag: lineTag("$") } },
    { $match: { tag: { $ne: null } } },
    {
      $group: {
        _id: { tag: "$tag", bucket: minuteBucket(query.intervalMinutes) },
        relogins: { $sum: 1 },
        lastRelogin: { $max: "$timestamp" },
      },
    },
    {
      $group: {
        _id: "$_id.tag",
        relogins: { $sum: "$relogins" },
        lastRelogin: { $max: "$lastRelogin" },
        buckets: {
          $push: {
            timestamp: isoTimestamp("$_id.bucket"),
            relogins: "$relogins",
          },
        },
      },
    },
  ];
}
