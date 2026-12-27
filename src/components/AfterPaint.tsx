"use client";

import { startTransition, useEffect, useRef, useState, type ReactNode } from "react";

interface Turn {
  start: () => void;
}

const waiting: Turn[] = [];
let current: Turn | null = null;

/** Le da el turno al primero de la fila cuando el navegador ya dibujó lo anterior. */
function next() {
  if (current || waiting.length === 0) return;
  const turn = waiting.shift()!;
  current = turn;
  requestAnimationFrame(() => setTimeout(() => (current === turn ? turn.start() : undefined), 0));
}

function release(turn: Turn) {
  const index = waiting.indexOf(turn);
  if (index >= 0) waiting.splice(index, 1);
  if (current !== turn) return;
  current = null;
  next();
}

/**
 * Monta su contenido después de que se dibujó el resto, y de a uno por vez si hay varios en la pantalla,
 * para que lo pesado no demore lo primero que se ve. `fallback` reserva el lugar mientras tanto.
 * Para volver a empezar con otro contenido hay que cambiarle la `key`: así nunca queda el anterior.
 */
export function AfterPaint({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  const [isReady, setIsReady] = useState(false);
  const turnRef = useRef<Turn | null>(null);

  useEffect(() => {
    const turn: Turn = { start: () => startTransition(() => setIsReady(true)) };
    turnRef.current = turn;
    waiting.push(turn);
    next();
    return () => release(turn);
  }, []);

  // El turno se libera con el contenido ya montado.
  useEffect(() => {
    if (isReady && turnRef.current) release(turnRef.current);
  }, [isReady]);

  return isReady ? children : fallback;
}
