/**
 * The admin agent's sandbox: one named, persistent Vercel Sandbox that holds
 * the saved memory file AND runs the admin agent's computations.
 *
 * Isolation rules:
 *  - no internet access (networkPolicy "deny-all"): model-written commands
 *    cannot reach any site, and the store data comes in only through the
 *    back-office tools, which pass it in as files;
 *  - each command has a timeout and its output is capped;
 *  - the sandbox is used only from the admin route, never by the shopping agent.
 *
 * Server-only.
 */
import { Sandbox } from "@vercel/sandbox";
import { describeFailure } from "@/lib/admin-output-check";

// Override with ADMIN_SANDBOX_NAME to test against a brand-new sandbox; defaults to the production name.
const SANDBOX_NAME = process.env.ADMIN_SANDBOX_NAME?.trim() || "shipshop-admin-memory";
export const MEMORY_PATH = "memory.md";
export const MEMORY_MAX_CHARS = 8000;
const COMMAND_TIMEOUT_MS = 20_000;
const OUTPUT_LIMIT = 4000;

export type BashResult =
  | { ok: true; exitCode: number; stdout: string; stderr: string; truncated: boolean }
  | { ok: false; error: string };

let sandboxPromise: Promise<Sandbox> | null = null;

/** One persistent sandbox per deployment; reused across conversations. */
export function getAdminSandbox(): Promise<Sandbox> {
  if (!sandboxPromise) {
    sandboxPromise = Sandbox.getOrCreate({
      name: SANDBOX_NAME,
      persistent: true,
      timeout: 10 * 60 * 1000,
      networkPolicy: "deny-all",
      onCreate: async (sbx) => {
        await sbx.writeFiles([
          {
            path: MEMORY_PATH,
            content: Buffer.from(
              "# Admin memory\n\nSaved preferences, corrections and business context. Store data always wins over this file.\n",
            ),
          },
        ]);
      },
    }).catch((err) => {
      sandboxPromise = null; // allow a retry on the next request
      throw err;
    });
  }
  return sandboxPromise;
}

function clip(text: string): { text: string; truncated: boolean } {
  return text.length > OUTPUT_LIMIT
    ? { text: `${text.slice(0, OUTPUT_LIMIT)}\n[output truncated]`, truncated: true }
    : { text, truncated: false };
}

/**
 * Run a Node.js script in the admin sandbox without any shell quoting: the
 * code is written to a file and run with `node <file>`. This avoids bash
 * mangling quotes, backticks and parentheses inside `node -e "..."`.
 */
export async function runAdminScript(script: string): Promise<BashResult> {
  "use step";
  try {
    const sbx = await getAdminSandbox();
    const file = `scripts/calc-${Date.now()}-${Math.floor(Math.random() * 1e6)}.mjs`;
    await sbx.runCommand({ cmd: "mkdir", args: ["-p", "scripts"], timeoutMs: 10_000 });
    await sbx.writeFiles([{ path: file, content: Buffer.from(script) }]);
    const result = await sbx.runCommand({ cmd: "node", args: [file], timeoutMs: COMMAND_TIMEOUT_MS });
    const out = clip(await result.stdout());
    const err = clip(await result.stderr());
    if (result.exitCode !== 0) {
      console.warn(`[admin-sandbox] script failed ${describeFailure(result.exitCode, err.text)}`);
    }
    return {
      ok: true,
      exitCode: result.exitCode,
      stdout: out.text,
      stderr: err.text,
      truncated: out.truncated || err.truncated,
    };
  } catch (error) {
    console.error(
      `[admin-sandbox] could not run a script: ${error instanceof Error ? error.name : "unknown error"}`,
    );
    return { ok: false, error: "The admin sandbox could not run that script right now." };
  }
}

/** Run one command in the admin sandbox. Used by the bash tool. */
export async function runAdminCommand(cmd: string, cwd?: string): Promise<BashResult> {
  "use step";
  try {
    const sbx = await getAdminSandbox();
    const result = await sbx.runCommand({
      cmd: "bash",
      args: ["-lc", cmd],
      cwd,
      timeoutMs: COMMAND_TIMEOUT_MS,
    });
    const out = clip(await result.stdout());
    const err = clip(await result.stderr());
    if (result.exitCode !== 0) {
      // Server-side only: exit code and the first error line, never the command or the data.
      console.warn(`[admin-sandbox] command failed ${describeFailure(result.exitCode, err.text)}`);
    }
    return {
      ok: true,
      exitCode: result.exitCode,
      stdout: out.text,
      stderr: err.text,
      truncated: out.truncated || err.truncated,
    };
  } catch (error) {
    console.error(
      `[admin-sandbox] could not run a command: ${error instanceof Error ? error.name : "unknown error"}`,
    );
    return { ok: false, error: "The admin sandbox could not run that command right now." };
  }
}

const DATA_DIR = "data";
const DATA_FILE_LIMIT = 2_000_000; // bytes per saved dataset

/**
 * Save a back-office result into the sandbox as JSON so commands can work on
 * the real store data (the sandbox has no internet). Called by the code that
 * runs the read-only tools, never by the model, so the numbers cannot be typed
 * in by the model.
 */
export async function saveDataset(
  name: string,
  value: unknown,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  "use step";
  try {
    const safe = name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60) || "dataset";
    const json = JSON.stringify(value);
    if (json.length > DATA_FILE_LIMIT) return { ok: false, error: "That dataset is too large to save." };
    const sbx = await getAdminSandbox();
    await sbx.runCommand({ cmd: "mkdir", args: ["-p", DATA_DIR], timeoutMs: 10_000 });
    await sbx.writeFiles([{ path: `${DATA_DIR}/${safe}.json`, content: Buffer.from(json) }]);
    return { ok: true, path: `${DATA_DIR}/${safe}.json` };
  } catch {
    return { ok: false, error: "The data could not be saved to the sandbox." };
  }
}

/** Read the memory file. Returns "" if the file is missing (new sandbox). */
export async function readMemory(): Promise<string> {
  try {
    const sbx = await getAdminSandbox();
    const buf = await sbx.readFileToBuffer({ path: MEMORY_PATH });
    return buf ? buf.toString("utf8") : "";
  } catch {
    return "";
  }
}

/** Append one note to the memory file, keeping it under the size limit. */
export async function appendMemory(note: string): Promise<{ ok: true } | { ok: false; error: string }> {
  "use step";
  try {
    const sbx = await getAdminSandbox();
    const current = (await readMemory()) || "";
    const line = `- ${note.replace(/\s+/g, " ").trim()}`;
    let next = `${current.trimEnd()}\n${line}\n`;
    if (next.length > MEMORY_MAX_CHARS) {
      // Drop the oldest notes first so the file stays under the limit.
      const lines = next.split("\n");
      while (next.length > MEMORY_MAX_CHARS && lines.length > 3) {
        lines.splice(2, 1);
        next = lines.join("\n");
      }
    }
    await sbx.writeFiles([{ path: MEMORY_PATH, content: Buffer.from(next) }]);
    return { ok: true };
  } catch {
    return { ok: false, error: "The memory could not be saved right now." };
  }
}
