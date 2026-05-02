import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Level = "debug" | "info" | "warn" | "error";

const LEVELS: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const LOG_DIR = join(homedir(), ".cache", "ask-experts", "log");
const LOG_FILE = join(LOG_DIR, "server.log");
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 3;

let currentLevel: Level = "info";
let fileLoggingEnabled = true;

export function setLogLevel(level: Level): void {
  currentLevel = level;
}

export function disableFileLogging(): void {
  fileLoggingEnabled = false;
}

function rotateIfNeeded(): void {
  try {
    if (!existsSync(LOG_FILE)) return;
    const size = statSync(LOG_FILE).size;
    if (size < MAX_BYTES) return;
    for (let i = MAX_FILES - 1; i >= 1; i--) {
      const src = i === 1 ? LOG_FILE : `${LOG_FILE}.${i - 1}`;
      const dst = `${LOG_FILE}.${i}`;
      if (existsSync(src)) {
        try {
          renameSync(src, dst);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // best effort
  }
}

function writeFile(line: string): void {
  if (!fileLoggingEnabled) return;
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    rotateIfNeeded();
    appendFileSync(LOG_FILE, line + "\n", "utf8");
  } catch {
    // never crash on logging failure
  }
}

function emit(level: Level, msg: string): void {
  if (LEVELS[level] < LEVELS[currentLevel]) return;
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] ${msg}`;
  // stderr is the standard MCP stdio side-channel
  process.stderr.write(line + "\n");
  writeFile(line);
}

export const log = {
  debug: (msg: string) => emit("debug", msg),
  info: (msg: string) => emit("info", msg),
  warn: (msg: string) => emit("warn", msg),
  error: (msg: string) => emit("error", msg),
};

export function maskKey(key: string): string {
  if (key.length <= 8) return "****";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}
