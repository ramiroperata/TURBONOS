"use client";

const SCRIPT = `if(/[?&]view=(?!monitor\\b)/i.test(location.search))document.documentElement.dataset.booting=""`;

/**
 * El servidor manda siempre Renta fija, porque la página es la misma para todos. Si el enlace pide otra
 * vista, este script marca `data-booting` antes del primer dibujo y `globals.css` tapa el contenido;
 * TurbonosApp saca la marca cuando ya leyó la URL. En una navegación interna no hace falta y no corre.
 */
export function BootScreen() {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: SCRIPT }}
    />
  );
}
