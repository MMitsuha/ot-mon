import { buildManageBasePath } from "@/lib/device-proxy";
import { DASHBOARD_TIME_RANGES, type DashboardHours } from "@/lib/time-range";
import type { DeviceInfo } from "@/lib/types";

interface DashboardControlsProps {
  devices: readonly DeviceInfo[];
  selectedDevice: string;
  onSelectDevice: (deviceIp: string) => void;
  hours: DashboardHours;
  onSelectHours: (hours: DashboardHours) => void;
  isLoading: boolean;
}

export default function DashboardControls({
  devices,
  selectedDevice,
  onSelectDevice,
  hours,
  onSelectHours,
  isLoading,
}: DashboardControlsProps) {
  const manageHref = selectedDevice
    ? buildManageBasePath(selectedDevice)
    : null;

  return (
    <div className="flex flex-wrap items-center gap-3">
      <select
        aria-label="Device"
        value={selectedDevice}
        onChange={(e) => onSelectDevice(e.target.value)}
        className="appearance-none rounded-lg border border-[var(--card-border-hover)] bg-[var(--card-bg)] px-4 py-2 pr-8 text-sm text-[var(--text-primary)] outline-none transition-all duration-200 focus:border-[var(--text-dim)] focus:ring-1 focus:ring-[var(--text-dim)] hover:border-[var(--card-border-hover)] cursor-pointer"
        style={{
          backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%23888' d='M2 4l4 4 4-4'/%3E%3C/svg%3E")`,
          backgroundRepeat: "no-repeat",
          backgroundPosition: "right 10px center",
        }}
      >
        {devices.map((d) => (
          <option key={d.device_ip} value={d.device_ip}>
            {d.device_name}
          </option>
        ))}
      </select>

      <div
        role="group"
        aria-label="Time range"
        className="flex rounded-lg border border-[var(--card-border-hover)] overflow-hidden"
      >
        {DASHBOARD_TIME_RANGES.map((r) => (
          <button
            type="button"
            key={r.hours}
            aria-pressed={hours === r.hours}
            onClick={() => onSelectHours(r.hours)}
            className={`px-4 py-2 text-sm transition-all duration-200 ${
              hours === r.hours
                ? "bg-[var(--text-primary)] text-[var(--color-background)]"
                : "bg-[var(--card-bg)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[#1a1a1a]"
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {manageHref ? (
        <a
          href={manageHref}
          className="inline-flex items-center rounded-lg border border-[var(--card-border-hover)] bg-[var(--card-bg)] px-4 py-2 text-sm text-[var(--text-primary)] transition-all duration-200 hover:border-[var(--text-dim)] hover:bg-[#1a1a1a]"
        >
          Manage
        </a>
      ) : (
        <button
          type="button"
          disabled
          className="inline-flex cursor-not-allowed items-center rounded-lg border border-[var(--card-border-hover)] bg-[var(--card-bg)] px-4 py-2 text-sm text-[var(--text-dim)] opacity-60"
        >
          Manage
        </button>
      )}

      {isLoading && (
        <span role="status" className="text-xs text-[var(--text-dim)]">
          Loading...
        </span>
      )}
    </div>
  );
}
