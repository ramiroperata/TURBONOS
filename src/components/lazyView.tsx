"use client";

import { useEffect, useState, type ComponentType, type ReactNode } from "react";

type LazyView<P> = ComponentType<P> & {
  /** Baja el código sin mostrar nada. Si falla no avisa: se vuelve a pedir al abrir la vista. */
  preload: () => void;
};

/**
 * Una vista cuyo código no viene en la carga inicial. Si ya se bajó sale en el primer dibujo; `next/dynamic`
 * la demora hasta 300 ms aunque el código esté listo.
 *
 * `isNeeded` es para los paneles que están siempre montados pero cerrados: no se bajan hasta que se abren.
 */
export function lazyView<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { loading = null, isNeeded = () => true }: { loading?: ReactNode; isNeeded?: (props: P) => boolean } = {}
): LazyView<P> {
  let loaded: ComponentType<P> | null = null;
  let request: Promise<void> | null = null;

  const fetchView = () =>
    (request ??= load().then(
      (View) => {
        loaded = View;
      },
      (error) => {
        request = null;
        throw error;
      }
    ));

  function View(props: P) {
    const [, setIsReady] = useState(false);
    const [error, setError] = useState<{ cause: unknown } | null>(null);
    const needed = isNeeded(props);

    useEffect(() => {
      if (!needed || loaded) return;
      let active = true;
      fetchView().then(
        () => active && setIsReady(true),
        (cause) => active && setError({ cause })
      );
      return () => {
        active = false;
      };
    }, [needed]);

    if (error) throw error.cause;
    const Loaded = loaded;
    return Loaded ? <Loaded {...props} /> : needed ? loading : null;
  }

  return Object.assign(View, { preload: () => void fetchView().catch(() => {}) });
}
