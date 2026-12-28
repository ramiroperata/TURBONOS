"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error("[TURBONOS global error boundary]", error);
  }, [error]);

  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;

  return (
    <html lang="es-AR">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "#0d1117",
          color: "#e6edf3",
          fontFamily: "system-ui, -apple-system, sans-serif",
          padding: "1.5rem",
        }}
      >
        <title>Error | TURBONOS</title>
        <main
          role="alert"
          style={{
            width: "100%",
            maxWidth: "30rem",
            backgroundColor: "#141a20",
            border: "1px solid #26303c",
            borderRadius: "0.75rem",
            padding: "1.5rem",
          }}
        >
          <h1 style={{ margin: "0 0 0.5rem", fontSize: "1.125rem", fontWeight: 600 }}>
            TURBONOS tuvo un problema inesperado
          </h1>
          <p style={{ margin: "0 0 1rem", fontSize: "0.875rem", color: "#9aa7b4", lineHeight: 1.5 }}>
            No se pudo completar la carga de la aplicación. Intentá recargar o reintentar la operación.
          </p>
          {digest && (
            <p
              style={{
                margin: "0 0 1rem",
                fontSize: "0.75rem",
                color: "#8290a0",
                fontFamily: "ui-monospace, SFMono-Regular, monospace",
              }}
            >
              ref: {digest}
            </p>
          )}
          <button
            type="button"
            onClick={() => retry()}
            style={{
              backgroundColor: "#d4a84f",
              color: "#11161c",
              border: "none",
              borderRadius: "0.5rem",
              padding: "0.55rem 0.9rem",
              fontSize: "0.8125rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reintentar
          </button>
        </main>
      </body>
    </html>
  );
}
