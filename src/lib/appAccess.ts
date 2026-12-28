/** Valida `Authorization: Basic base64(usuario:clave)`. El usuario se ignora. */
export function isAuthorized(header: string | null, password: string): boolean {
  const encoded = header?.match(/^Basic\s+(\S+)$/i)?.[1];
  if (!encoded) return false;
  let decoded: string;
  try {
    decoded = new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const received = new TextEncoder().encode(decoded.slice(separator + 1));
  const expected = new TextEncoder().encode(password);
  // Comparación de tiempo constante.
  let diff = received.length ^ expected.length;
  for (let i = 0; i < received.length; i++) diff |= received[i] ^ (expected[i % expected.length] ?? 0);
  return diff === 0;
}

/**
 * Con `APP_PASSWORD` activo, evita que CDNs o proxies compartan respuestas autenticadas:
 * agrega `Authorization` a `Vary` y reemplaza directivas de caché pública (`public`, `s-maxage`,
 * `stale-while-revalidate`) por `private, no-store`.
 */
export function applyProtectedCacheHeaders(
  headers: Headers,
  password: string | undefined = process.env.APP_PASSWORD
): void {
  if (!password) return;

  const existingVary = headers.get("vary");
  if (!existingVary) {
    headers.set("Vary", "Authorization");
  } else {
    const tokens = existingVary
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    if (!tokens.some((t) => t.toLowerCase() === "authorization")) {
      headers.set("Vary", [...tokens, "Authorization"].join(", "));
    }
  }

  const cacheControl = headers.get("cache-control");
  if (cacheControl && /\b(?:public|s-maxage=|stale-while-revalidate=)/i.test(cacheControl)) {
    headers.set("Cache-Control", "private, no-store");
  }
}
