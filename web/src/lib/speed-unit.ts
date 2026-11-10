/** How network speeds read: in bytes ("MB/s") or bits ("Mbps") per second. */
export type SpeedUnit = "bytes" | "bits";

export const DEFAULT_SPEED_UNIT: SpeedUnit = "bytes";

export const SPEED_UNIT_STORAGE_KEY = "ot-mon-speed-unit";

/** The choices, each named by the unit most readings come out in. */
export const SPEED_UNIT_OPTIONS: readonly {
  value: SpeedUnit;
  label: string;
}[] = [
  { value: "bytes", label: "MB/s" },
  { value: "bits", label: "Mbps" },
];

/**
 * Bytes/s in one K, M and G of each unit, smallest first; a speed chart rounds
 * its scale in these. Bytes count in 1024s. Bit rates count in 1000s, as line
 * rates are quoted, so 1 Mbps is 1,000,000 bit/s, or 125,000 bytes/s.
 */
export const SPEED_UNIT_SIZES: Record<
  SpeedUnit,
  readonly [kilo: number, mega: number, giga: number]
> = {
  bytes: [1024, 1024 ** 2, 1024 ** 3],
  bits: [125, 125_000, 125_000_000],
};

/** A stored choice; anything else, including none, is the default. */
export function parseSpeedUnit(value: string | null | undefined): SpeedUnit {
  return (
    SPEED_UNIT_OPTIONS.find((option) => option.value === value)?.value ??
    DEFAULT_SPEED_UNIT
  );
}
