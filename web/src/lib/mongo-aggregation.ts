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

/** `$objectToArray` throws for strings/arrays; treat unexpected IO payloads as empty. */
export function objectToArrayOrEmpty(input: unknown) {
  return {
    $objectToArray: {
      $cond: [{ $eq: [{ $type: input }, "object"] }, input, {}],
    },
  } as const;
}
