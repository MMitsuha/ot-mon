"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { FullscreenEnterIcon, FullscreenExitIcon } from "./icons";

interface ChartCardProps {
  title: ReactNode;
  icon?: ReactNode;
  legend?: ReactNode;
  actions?: ReactNode;
  fullscreenable?: boolean;
  children: ReactNode | ((props: { isFullscreen: boolean }) => ReactNode);
}

export default function ChartCard({
  title,
  icon,
  legend,
  actions,
  fullscreenable = false,
  children,
}: ChartCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    if (!fullscreenable) return;

    const onFs = () => {
      setIsFullscreen(document.fullscreenElement === cardRef.current);
    };

    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [fullscreenable]);

  const toggleFullscreen = useCallback(() => {
    if (!fullscreenable || !cardRef.current) return;

    if (document.fullscreenElement === cardRef.current) {
      void document.exitFullscreen().catch(() => setIsFullscreen(false));
      return;
    }

    void cardRef.current
      .requestFullscreen()
      .catch(() => setIsFullscreen(false));
  }, [fullscreenable]);

  const content =
    typeof children === "function" ? children({ isFullscreen }) : children;

  return (
    <div
      ref={cardRef}
      className={`rounded-xl border border-[var(--card-border)] bg-[var(--card-bg)] p-5 transition-all duration-300 ${
        fullscreenable && isFullscreen ? "flex h-screen w-screen flex-col" : ""
      }`}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {icon}
        <div className="min-w-0 shrink-0 text-sm font-semibold text-[var(--text-primary)]">
          {title}
        </div>
        {legend && (
          <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)]">
            {legend}
          </div>
        )}
        {(actions || fullscreenable) && (
          <div className="ml-auto flex items-center gap-2">
            {actions}
            {fullscreenable && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="rounded-lg p-1.5 text-[var(--text-dim)] transition-colors duration-200 hover:bg-[#1a1a1a] hover:text-[var(--text-primary)]"
                aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              >
                {isFullscreen ? <FullscreenExitIcon /> : <FullscreenEnterIcon />}
              </button>
            )}
          </div>
        )}
      </div>
      <div
        className={
          fullscreenable && isFullscreen ? "min-h-0 flex-1" : undefined
        }
      >
        {content}
      </div>
    </div>
  );
}
