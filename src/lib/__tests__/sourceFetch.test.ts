import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchFromSource, SourceBreaker } from "@/lib/macro/sources/sourceFetch";

let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === "/colgado") return; // acepta la conexión y no contesta nunca
    res.writeHead(200);
    res.write("primera parte, ");
    setTimeout(() => res.end("segunda parte"), 250);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const read = (path: string, timeoutMs: number, startTimeoutMs: number) =>
  fetchFromSource(`${base}${path}`, "La fuente", new SourceBreaker(), { cache: "no-store" }, (res) => res.text(), timeoutMs, startTimeoutMs);

describe("plazos de una descarga", () => {
  it("un sitio caído se corta sin esperar el plazo completo", async () => {
    const startedAt = Date.now();
    await expect(read("/colgado", 10_000, 100)).rejects.toThrow("La fuente tardó demasiado en responder");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("un archivo que ya empezó a llegar tiene el plazo completo", async () => {
    await expect(read("/lento", 10_000, 100)).resolves.toBe("primera parte, segunda parte");
  });
});
