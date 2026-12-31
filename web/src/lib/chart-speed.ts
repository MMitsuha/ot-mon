import { type ChartMarker, type ChartModel, chartX } from "@/lib/chart";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import type { ReloginMarker, SpeedDataPoint } from "@/lib/types";

/** Both histories use the API's UTC bucket starts. Events can exist by themselves. */
export function speedAnnotations(
  model: ChartModel,
  points: readonly SpeedDataPoint[] | undefined,
  relogins: readonly ReloginMarker[] | undefined,
  locale: Locale = DEFAULT_LOCALE,
) {
  const messages = getMessages(locale);
  const lines = new Map<number, string>();
  for (const { timestamp, connectedLine, totalLine } of points ?? []) {
    if (Number.isFinite(connectedLine) && Number.isFinite(totalLine)) {
      lines.set(Date.parse(timestamp), `${connectedLine} / ${totalLine}`);
    }
  }
  const events = new Map<number, { count: number; failed: number }>();
  for (const marker of relogins ?? []) {
    const time = Date.parse(marker.timestamp);
    if (
      !Number.isFinite(time) ||
      time + model.bucketMs <= model.rangeStart ||
      time > model.end ||
      !(marker.count > 0)
    ) {
      continue;
    }
    const previous = events.get(time);
    events.set(time, {
      count: (previous?.count ?? 0) + marker.count,
      failed: (previous?.failed ?? 0) + marker.failed,
    });
  }

  const markers: ChartMarker[] = Array.from(events, ([time, { failed }]) => ({
    time,
    // Clip only the visual position. Navigation needs the true UTC start.
    x: Math.max(0, chartX(model, time)),
    warning: failed > 0,
  })).sort((a, b) => a.time - b.time);

  function details(time: number) {
    const { count = 0, failed = 0 } = events.get(time) ?? {};
    return [
      {
        label: messages.speed.connected,
        value: !points
          ? messages.speed.unavailable
          : (lines.get(time) ?? messages.common.noSample),
      },
      {
        label: messages.speed.relogins,
        value: !relogins
          ? messages.speed.unavailable
          : failed > 0
            ? messages.speed.reloginFailedSummary(count, failed)
            : String(count),
      },
    ];
  }

  return { markers, details };
}
