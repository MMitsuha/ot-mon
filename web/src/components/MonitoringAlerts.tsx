"use client";

import { AlertTriangle, ChevronRight } from "lucide-react";
import { useLocale } from "@/components/LocaleProvider";
import type { DeviceInfo } from "@/lib/types";

type Props = {
  scopeNote?: string;
  missing: DeviceInfo[];
  interruptions: { device: string; name: string; count: number }[];
  allDevices: boolean;
  onSelectDevice: (ip: string) => void;
  onInspect: (ip: string) => void;
};

const linkStyle =
  "inline-flex min-h-9 max-w-full cursor-pointer items-center gap-1 rounded-sm hover:underline focus-visible:ring-2 max-md:min-h-11 pointer-coarse:min-h-11";

export default function MonitoringAlerts({
  scopeNote,
  missing,
  interruptions,
  allDevices,
  onSelectDevice,
  onInspect,
}: Props) {
  const { messages } = useLocale();
  if (!scopeNote && !interruptions.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 border-b bg-warning/5 px-4 py-2 text-sm sm:px-6">
      {scopeNote && (
        <strong className="inline-flex items-center gap-2 font-medium text-warning-text max-sm:min-h-7 max-sm:basis-full">
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
          {scopeNote}
        </strong>
      )}
      {missing.map((member) => (
        <button
          type="button"
          className={linkStyle + " text-warning-text"}
          key={member.device_ip}
          onClick={() => onSelectDevice(member.device_ip)}
        >
          <span className="wrap-anywhere">
            {messages.header.missing(member.device_name)}
          </span>
          <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </button>
      ))}
      {interruptions.map(({ device, name, count }) => (
        <button
          type="button"
          key={device}
          className={linkStyle + " font-medium text-destructive-text"}
          onClick={() => onInspect(device)}
        >
          <span className="wrap-anywhere">
            {allDevices
              ? messages.header.inspect(name, count)
              : [
                  messages.overview.notConnected(count),
                  messages.header.inspectLines,
                ].join(" · ")}
          </span>
          <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
