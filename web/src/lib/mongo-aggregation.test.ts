import { describe, expect, test } from "bun:test";
import {
  objectToArrayOrEmpty,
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
});
