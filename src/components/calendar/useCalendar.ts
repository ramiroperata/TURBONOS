"use client";

import { useState } from "react";
import { usePolledJson } from "@/lib/usePolledJson";
import type { CalendarResponse } from "@/types/calendar";

const POLL_MS = 30 * 60_000;
const RETRY_MS = [15_000, 30_000, 60_000] as const;

/** Lo último de esta pestaña: volver a la vista lo muestra al instante mientras se actualiza. */
let lastCalendar: CalendarResponse | null = null;

export function useCalendar() {
  const [calendar, setCalendar] = useState<CalendarResponse | null>(() => lastCalendar);
  const [failed, setFailed] = useState(false);
  const { refresh } = usePolledJson<CalendarResponse>("/api/calendar", {
    intervalMs: POLL_MS,
    retryMs: RETRY_MS,
    onData: (data) => {
      lastCalendar = data;
      setCalendar(data);
      setFailed(false);
    },
    onError: () => setFailed(true),
  });
  return { calendar, failed, refresh };
}
