/** Maximum age for including an earlier reading in a fleet sample. */
export const FLEET_LOOKBACK_MS = 5 * 60_000;

/** Convert device-provided telemetry without letting one malformed value fail an aggregation. */
export function toDoubleOrZero(input: unknown) {
  return {
    $convert: {
      input,
      to: "double",
      onError: 0,
      onNull: 0,
    },
  } as const;
}

/** A missing sensor reading must not count as a real zero in statistics. */
export function toDoubleOrNull(input: unknown) {
  return {
    $convert: { input, to: "double", onError: null, onNull: null },
  } as const;
}

/** `$objectToArray` throws for strings/arrays; treat unexpected IO payloads as empty. */
export function objectToArrayOrEmpty(input: unknown) {
  return {
    $objectToArray: {
      $cond: [{ $eq: [{ $type: input }, "object"] }, input, {}],
    },
  } as const;
}

/** Truncates `date` to the start of its `binSize`-minute bucket. */
export function minuteBucket(binSize: number, date: unknown = "$timestamp") {
  return {
    $dateTrunc: {
      date,
      unit: "minute",
      binSize,
    },
  } as const;
}

/** Renders a date as the ISO-8601 UTC string carried by the dashboard DTOs. */
export function isoTimestamp(date: unknown) {
  return {
    $dateToString: {
      format: "%Y-%m-%dT%H:%M:%S.000Z",
      date,
    },
  } as const;
}

/** Reads `field` from each `{ k, v }` pair of an objectToArrayOrEmpty result. */
function entryValues(entries: string, field: string) {
  return {
    $map: {
      input: entries,
      as: "d",
      in: toDoubleOrZero(`$$d.v.${field}`),
    },
  } as const;
}

export function sumOfEntries(entries: string, field: string) {
  return { $sum: entryValues(entries, field) } as const;
}

export function maxOfEntries(entries: string, field: string) {
  return { $max: entryValues(entries, field) } as const;
}

/** `part / total` in percent with one decimal; a total below one counts as one. */
export function roundedPercent(part: unknown, total: unknown) {
  return {
    $round: [
      {
        $multiply: [{ $divide: [part, { $max: [total, 1] }] }, 100],
      },
      1,
    ],
  } as const;
}

/** Rounds `input` to `places` decimals, treating a missing value as zero. */
export function roundOrZero(input: unknown, places: number) {
  return { $round: [{ $ifNull: [input, 0] }, places] } as const;
}
