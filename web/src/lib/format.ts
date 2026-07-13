export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec)) return "-";
  const mbps = bytesPerSec / 1_048_576;
  if (mbps >= 1000) {
    return `${(mbps / 1024).toFixed(1)} GB/s`;
  }
  if (mbps >= 1) {
    return `${mbps.toFixed(1)} MB/s`;
  }
  return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "-";
  if (bytes >= 1_099_511_627_776) {
    return `${(bytes / 1_099_511_627_776).toFixed(1)} TB`;
  }
  if (bytes >= 1_073_741_824) {
    return `${(bytes / 1_073_741_824).toFixed(1)} GB`;
  }
  if (bytes >= 1_048_576) {
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function formatKbps(kbps: number): string {
  if (!Number.isFinite(kbps)) return "-";
  if (kbps >= 1_048_576) {
    return `${(kbps / 1_048_576).toFixed(1)} GB/s`;
  }
  if (kbps >= 1024) {
    return `${(kbps / 1024).toFixed(1)} MB/s`;
  }
  return `${kbps.toFixed(0)} KB/s`;
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return "-";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${ms.toFixed(1)}ms`;
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "-";
  return `${value.toFixed(1)}%`;
}

export function formatTime(isoString: string): string {
  const date = new Date(isoString);
  if (!Number.isFinite(date.getTime())) return "-";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}
