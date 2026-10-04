import type { ReactNode } from "react";

/** A 16px line icon drawn in a single stroke color. */
function StrokeIcon({
  stroke,
  children,
}: {
  stroke: string;
  children: ReactNode;
}) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke={stroke}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export function SpeedIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 2v8" stroke="var(--color-download)" strokeWidth="1.5" />
      <polyline
        points="2.5 7.5 5 10 7.5 7.5"
        stroke="var(--color-download)"
        strokeWidth="1.5"
      />
      <path d="M11 14V6" stroke="var(--color-upload)" strokeWidth="1.5" />
      <polyline
        points="8.5 8.5 11 6 13.5 8.5"
        stroke="var(--color-upload)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function CpuIcon() {
  return (
    <StrokeIcon stroke="var(--color-cpu)">
      <rect x="1" y="1" width="14" height="14" rx="2" />
      <path d="M4 8h2l1-3 2 6 1-3h2" />
    </StrokeIcon>
  );
}

export function MemoryIcon() {
  return (
    <StrokeIcon stroke="var(--color-memory)">
      <rect x="2" y="1" width="4" height="14" rx="1" />
      <rect x="10" y="1" width="4" height="14" rx="1" />
      <line x1="4" y1="4" x2="4" y2="12" />
      <line x1="12" y1="4" x2="12" y2="12" />
    </StrokeIcon>
  );
}

export function DiskIcon() {
  return (
    <StrokeIcon stroke="#888">
      <rect x="1" y="4" width="14" height="8" rx="2" />
      <line x1="4" y1="7" x2="4" y2="9" />
      <line x1="7" y1="7" x2="7" y2="9" />
    </StrokeIcon>
  );
}

export function FullscreenEnterIcon() {
  return (
    <StrokeIcon stroke="currentColor">
      <polyline points="10 1 15 1 15 6" />
      <polyline points="6 15 1 15 1 10" />
      <line x1="15" y1="1" x2="10" y2="6" />
      <line x1="1" y1="15" x2="6" y2="10" />
    </StrokeIcon>
  );
}

export function FullscreenExitIcon() {
  return (
    <StrokeIcon stroke="currentColor">
      <polyline points="6 1 6 6 1 6" />
      <polyline points="10 15 10 10 15 10" />
      <line x1="1" y1="6" x2="6" y2="1" />
      <line x1="15" y1="10" x2="10" y2="15" />
    </StrokeIcon>
  );
}
