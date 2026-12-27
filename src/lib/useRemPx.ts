"use client";

import { useSyncExternalStore } from "react";

/** El rem de un navegador sin tocar. */
export const REM_PX = 16;
const subscribeResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};

/** Cuántos píxeles mide un rem: crece con el monitor, y lo que se dibuja en píxeles tiene que acompañarlo. */
export const useRemPx = () =>
  useSyncExternalStore(subscribeResize, () => parseFloat(getComputedStyle(document.documentElement).fontSize) || REM_PX, () => REM_PX);
