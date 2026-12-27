"use client";

import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useId,
  useState,
} from "react";

type Cursor = { time: number; owner: string } | null;
const CursorContext = createContext<
  [Cursor, Dispatch<SetStateAction<Cursor>>] | null
>(null);

export function ChartCursorProvider({ children }: { children: ReactNode }) {
  const cursor = useState<Cursor>(null);
  return (
    <CursorContext.Provider value={cursor}>{children}</CursorContext.Provider>
  );
}

/** Share Unix milliseconds. Only the current owner can dismiss its cursor. */
export function useChartCursor() {
  const shared = useContext(CursorContext);
  const standalone = useState<Cursor>(null);
  const [cursor, update] = shared ?? standalone;
  const owner = useId();
  const setTime = useCallback(
    (time: number | null) => {
      update((previous) => {
        if (time === null) return previous?.owner === owner ? null : previous;
        if (previous?.owner === owner && previous.time === time)
          return previous;
        return { time, owner };
      });
    },
    [owner, update],
  );

  // A fullscreen plot or a disk series can disappear without a pointer leave.
  useEffect(() => () => setTime(null), [setTime]);

  return {
    time: cursor?.time ?? null,
    setTime,
    local: cursor?.owner === owner,
  };
}
