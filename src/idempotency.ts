import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type SeenEntry = {
  key: string;
  ts: string;
};

const MAX_KEYS = 2000;

function storagePath() {
  return join(process.cwd(), ".automation", "seen.json");
}

function ensureDir() {
  const dir = join(process.cwd(), ".automation");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function load(): SeenEntry[] {
  const p = storagePath();
  if (!existsSync(p)) return [];
  try {
    const raw = readFileSync(p, "utf8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x.key === "string" && typeof x.ts === "string");
  } catch {
    return [];
  }
}

function save(entries: SeenEntry[]) {
  ensureDir();
  writeFileSync(storagePath(), JSON.stringify(entries.slice(-MAX_KEYS), null, 2), "utf8");
}

export function computeBodyHash(rawBody: Buffer): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

/**
 * Returns true if this key is new and recorded; false if already seen.
 */
export function markIfNew(key: string): boolean {
  const entries = load();
  if (entries.some((e) => e.key === key)) return false;
  entries.push({ key, ts: new Date().toISOString() });
  save(entries);
  return true;
}

