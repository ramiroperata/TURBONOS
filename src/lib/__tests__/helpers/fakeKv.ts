/** Redis en memoria detrás del REST de Upstash, con los comandos que usa la app. */
export function createFakeKv(url = "https://kv.example") {
  const hashes: Record<string, Record<string, string>> = {};
  const strings: Record<string, string> = {};
  const commands: string[] = [];
  const run = ([name, key, ...args]: string[]): unknown => {
    commands.push(name);
    const hash = (hashes[key] ??= {});
    switch (name) {
      case "HSET":
        for (let i = 0; i < args.length; i += 2) hash[args[i]] = args[i + 1];
        return args.length / 2;
      case "HDEL":
        for (const field of args) delete hash[field];
        return args.length;
      case "HKEYS":
        return Object.keys(hash);
      case "HMGET":
        return args.map((f) => hash[f] ?? null);
      case "EXISTS":
        return key in strings ? 1 : 0;
      case "GET":
        return strings[key] ?? null;
      case "SET":
        strings[key] = args[0];
        return "OK";
      default:
        throw new Error(`Comando sin simular: ${name}`);
    }
  };
  const fetchKv = (input: string, init?: { body?: string }) =>
    input === url ? Response.json({ result: run(JSON.parse(init!.body!) as string[]) }) : null;
  return { config: { url, token: "t" }, hashes, strings, commands, fetchKv };
}
