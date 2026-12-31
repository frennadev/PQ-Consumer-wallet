// Persist rate-limit and quota counters across process restarts.
// Render's filesystem is ephemeral, so a deploy still clears a file store.
// Set REDIS_URL (Render Key Value) when that add-on exists. Until then the
// process writes RELAY_STATE_PATH, defaulting to a file in the working directory.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface StateStore {
  load(): Promise<string | null>;
  save(raw: string): Promise<void>;
}

export function fileStore(path: string): StateStore {
  return {
    async load() {
      try { return readFileSync(path, "utf8"); }
      catch { return null; }
    },
    async save(raw: string) {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.tmp`;
      writeFileSync(tmp, raw);
      renameSync(tmp, path);
    },
  };
}

/** Minimal Redis GET/SET over a redis:// URL. No extra dependency. */
export function redisStore(url: string): StateStore {
  return {
    async load() {
      const reply = await redisCommand(url, ["GET", "aether-relayer-state"]);
      return typeof reply === "string" ? reply : null;
    },
    async save(raw: string) {
      await redisCommand(url, ["SET", "aether-relayer-state", raw]);
    },
  };
}

export function storeFromEnv(): StateStore | null {
  const redis = process.env.REDIS_URL?.trim() || process.env.RELAY_REDIS_URL?.trim();
  if (redis) return redisStore(redis);
  const path = process.env.RELAY_STATE_PATH?.trim();
  if (path === "off" || path === "memory") return null;
  return fileStore(path || ".relayer-state.json");
}

async function redisCommand(url: string, args: string[]): Promise<string | null> {
  const parsed = new URL(url);
  const net = await import("node:net");
  const port = Number(parsed.port || 6379);
  const host = parsed.hostname;
  const password = parsed.password ? decodeURIComponent(parsed.password) : "";
  return await new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("redis timeout")); }, 2_000);
    socket.on("error", (err) => { clearTimeout(timer); reject(err); });
    socket.on("data", (chunk) => { chunks.push(Buffer.from(chunk)); });
    socket.on("connect", () => {
      const parts = password ? [["AUTH", password], args] : [args];
      for (const cmd of parts) {
        let out = `*${cmd.length}\r\n`;
        for (const arg of cmd) out += `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`;
        socket.write(out);
      }
    });
    socket.on("end", () => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString("utf8");
      const lines = text.split("\r\n");
      // Last bulk or null reply.
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i] === "$-1") return resolve(null);
        if (lines[i]?.startsWith("$")) return resolve(lines[i + 1] ?? null);
        if (lines[i]?.startsWith("+")) return resolve(lines[i]!.slice(1));
        if (lines[i]?.startsWith("-")) return reject(new Error("redis error"));
      }
      resolve(null);
    });
    socket.setTimeout(2_000, () => socket.end());
    setTimeout(() => socket.end(), 50);
  });
}
