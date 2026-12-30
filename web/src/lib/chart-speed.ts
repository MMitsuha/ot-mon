import { type ChartMarker, type ChartModel, chartX } from "@/lib/chart";
import { DEFAULT_LOCALE, getMessages, type Locale } from "@/lib/i18n";
import type { ReloginMarker, SpeedDataPoint } from "@/lib/types";

/** Both histories use the API's UTC bucket starts. Events can exist by themselves. */
export function speedAnnotations(
  model: ChartModel,
  points: readonly SpeedDataPoint[],
  relogins: readonly ReloginMarker[] | undefined,
  locale: Locale = DEFAULT_LOCALE,
) {
  const messages = getMessages(locale);
  const lines = new Map<number, string>();
  for (const { timestamp, connectedLine, totalLine } of points) {
    if (Number.isFinite(connectedLine) && Number.isFinite(totalLine)) {
      lines.set(Date.parse(timestamp), `${connectedLine} / ${totalLine}`);
    }
  }
  const events = new Map<number, { count: number; failed: number }>();
  for (const marker of relogins ?? []) {
    const bucket = Date.parse(marker.timestamp);
    if (
      model.empty ||
      !Number.isFinite(bucket) ||
      bucket + model.bucketMs <= model.start ||
      bucket > model.end
    ) {
      continue;
    }
    // The first event bucket can start before a partially covered range.
    const time = Math.max(bucket, model.start);
    const previous = events.get(time);
    events.set(time, {
      count: (previous?.count ?? 0) + marker.count,
      failed: (previous?.failed ?? 0) + marker.failed,
    });
  }

  const markers: ChartMarker[] = Array.from(events, ([time, { failed }]) => ({
    time,
    x: chartX(model, time),
    warning: failed > 0,
  }));

  function details(time: number) {
    const { count = 0, failed = 0 } = events.get(time) ?? {};
    return [
      {
        label: messages.speed.connected,
        value: lines.get(time) ?? messages.common.noSample,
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
