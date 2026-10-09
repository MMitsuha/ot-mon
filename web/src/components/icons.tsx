import type { ReactNode, SVGProps } from "react";

/** A 24-unit line icon in the current text color. */
function Icon({
  size,
  strokeWidth = 1.6,
  children,
  ...props
}: SVGProps<SVGSVGElement> & { size: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

type IconProps = { size?: number; className?: string };

export function SunIcon({ size = 17, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </Icon>
  );
}

export function MoonIcon({ size = 17, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </Icon>
  );
}

export function ChevronDownIcon({ size = 14, className }: IconProps) {
  return (
    <Icon size={size} strokeWidth={1.7} className={className}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  );
}

export function ExternalLinkIcon({ size = 14 }: IconProps) {
  return (
    <Icon size={size} strokeWidth={1.7}>
      <path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Icon>
  );
}

export function WarningIcon({ size = 18 }: IconProps) {
  return (
    <Icon size={size}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4M12 17h.01" />
    </Icon>
  );
}

export function RefreshIcon({ size = 14 }: IconProps) {
  return (
    <Icon size={size} strokeWidth={1.7}>
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5" />
    </Icon>
  );
}

export function ExpandIcon({ size = 16 }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </Icon>
  );
}

export function CollapseIcon({ size = 15 }: IconProps) {
  return (
    <Icon size={size}>
      <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
    </Icon>
  );
}
