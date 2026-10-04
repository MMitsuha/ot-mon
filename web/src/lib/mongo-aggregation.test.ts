import { describe, expect, test } from "bun:test";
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

describe("Mongo aggregation expressions", () => {
  test("converts malformed or missing telemetry to zero", () => {
    expect(toDoubleOrZero("$cpu.usage")).toEqual({
      $convert: {
        input: "$cpu.usage",
        to: "double",
        onError: 0,
        onNull: 0,
      },
    });
  });

  test("guards objectToArray against unexpected device payloads", () => {
    expect(objectToArrayOrEmpty("$io.current")).toEqual({
      $objectToArray: {
        $cond: [
          { $eq: [{ $type: "$io.current" }, "object"] },
          "$io.current",
          {},
        ],
      },
    });
  });

  test("truncates sample timestamps to minute buckets", () => {
    expect(minuteBucket(5)).toEqual({
      $dateTrunc: { date: "$timestamp", unit: "minute", binSize: 5 },
    });
  });

  test("renders bucket dates as ISO-8601 UTC strings", () => {
    expect(isoTimestamp("$_id")).toEqual({
      $dateToString: { format: "%Y-%m-%dT%H:%M:%S.000Z", date: "$_id" },
    });
  });

  test("reduces one converted field across objectToArray entries", () => {
    const values = {
      $map: {
        input: "$_ioDevices",
        as: "d",
        in: toDoubleOrZero("$$d.v.rkbs"),
      },
    } as const;
    expect(sumOfEntries("$_ioDevices", "rkbs")).toEqual({ $sum: values });
    expect(maxOfEntries("$_ioDevices", "rkbs")).toEqual({ $max: values });
  });

  test("never divides a percentage by a zero total", () => {
    expect(roundedPercent("$diskUsed", "$diskTotal")).toEqual({
      $round: [
        {
          $multiply: [
            { $divide: ["$diskUsed", { $max: ["$diskTotal", 1] }] },
            100,
          ],
        },
        1,
      ],
    });
  });

  test("rounds a missing accumulator as zero", () => {
    expect(roundOrZero("$ioMaxUtil", 1)).toEqual({
      $round: [{ $ifNull: ["$ioMaxUtil", 0] }, 1],
    });
  });
});
