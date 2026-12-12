/**
 * The complete tool set for the ADMIN agent: the read-only back-office tools
 * plus the sandbox `bash` tool and the memory tool.
 *
 * How the sandbox gets real data: after each read-only tool returns, its
 * result is saved into the sandbox as `data/<dataset>.json` by this code (not
 * by the model). The sandbox has no internet, so `bash` can only work on those
 * files, and the numbers it uses are the store's, never typed in by the model.
 *
 * The shopping agent never imports this file.
 */
import { tool } from "ai";
import { z } from "zod";
import { adminTools } from "@/lib/admin-tools";
import { suspiciousOutputWarning } from "@/lib/admin-output-check";
import { appendMemory, runAdminCommand, runAdminScript, saveDataset } from "@/lib/admin-sandbox";

type Executable = { execute?: (input: never, options: never) => unknown };

/**
 * File name for one tool call: the dataset plus the filters that were used.
 * A different page, date window or filter gets its own file, so a later call
 * never overwrites an earlier one (page 2 of stock no longer replaces page 1).
 * The same call repeated maps to the same file, which is fine: same data.
 */
export function datasetFileName(dataset: string, input: unknown): string {
  const parts: string[] = [];
  if (input && typeof input === "object") {
    for (const [key, value] of Object.entries(input as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) {
      if (value === null || value === undefined) continue;
      const text = Array.isArray(value) ? value.join("+") : String(value);
      parts.push(`${key}-${text}`);
    }
  }
  const suffix = parts.join("_").replace(/[^a-zA-Z0-9_+.-]/g, "-").slice(0, 120);
  return suffix ? `${dataset}_${suffix}` : dataset;
}

/** Wrap a read-only tool so a successful result is also saved to the sandbox. */
function withDataset<T extends Executable>(base: T, dataset: string): T {
  const original = base.execute;
  if (!original) return base;
  return {
    ...base,
    execute: async (input: never, options: never) => {
      const result = (await (original as (i: never, o: never) => Promise<unknown>)(input, options)) as {
        ok?: boolean;
      } | null;
      if (result && result.ok === true) {
        const saved = await saveDataset(datasetFileName(dataset, input), result);
        return {
          ...result,
          sandboxFile: saved.ok ? saved.path : null,
          sandboxNote: saved.ok
            ? `Saved to ${saved.path} in the sandbox. Read exactly this file in bash; other calls are saved to other files (for example each stock page has its own file).`
            : "Could not save to the sandbox; say so if you needed to calculate.",
        };
      }
      return result;
    },
  } as T;
}

export const adminAgentTools = {
  getSupportTickets: withDataset(adminTools.getSupportTickets, "tickets"),
  getReturnsHistory: withDataset(adminTools.getReturnsHistory, "returns"),
  getInventoryStock: withDataset(adminTools.getInventoryStock, "stock"),
  getSalesAnalytics: withDataset(adminTools.getSalesAnalytics, "sales"),
  searchCatalog: adminTools.searchCatalog,
  listCategories: adminTools.listCategories,

  bash: tool({
    description:
      "Run a bash command in the admin sandbox to calculate on saved store data. " +
      "Use it for ALL arithmetic, totals, rates, rankings and joins: never calculate in your head. " +
      "The sandbox has no internet. Each back-office tool call saves its result as its own JSON file in data/, " +
      "and the tool result's sandboxFile field gives the exact path (for example data/stock_limit-200_lowStock-true_page-2.json). " +
      "Read the paths from those results; when you fetched several pages, read and combine every page's file. Use ls data to list them. " +
      'For calculations use language "node": plain Node.js (ES module) code that is saved to a file and run with node, ' +
      "so there is no shell quoting to get wrong. Read files with fs.readFileSync('data/sales.json','utf8'). " +
      'Use language "bash" only for simple shell commands such as ls data or head -c 400 data/sales.json. ' +
      "Prices and refunds are integer cents. Print the final numbers to stdout. Runs time out after 20 seconds.",
    // Every field is required (no optional or nullable keys), so the model cannot
    // fail validation by leaving one out.
    inputSchema: z.object({
      language: z
        .enum(["node", "bash"])
        .describe('"node" for calculations (code is saved to a file and run with node), "bash" for simple shell commands.'),
      code: z
        .string()
        .min(1)
        .max(8000)
        .describe("Node.js ES module code when language is node; a shell command when language is bash."),
      purpose: z.string().min(3).max(200).describe("One short line saying what this calculates, shown to the employee."),
    }),
    execute: async ({ language, code }) => {
      let result: Awaited<ReturnType<typeof runAdminScript>>;
      try {
        result = language === "node" ? await runAdminScript(code) : await runAdminCommand(code);
      } catch {
        // The sandbox step failed even after the workflow's retries.
        return { ok: false, error: "The admin sandbox could not be reached after several tries. No result was produced." };
      }
      // A clean exit that printed NaN/undefined/Infinity is a broken calculation, not a result.
      if (result.ok && result.exitCode === 0) {
        const warning = suspiciousOutputWarning(result.stdout);
        if (warning) {
          console.warn("[admin-sandbox] suspicious output flagged (NaN/undefined/Infinity)");
          return { ...result, warning };
        }
      }
      // A missing data file is the one failure the agent can fix itself: say exactly that.
      if (
        result.ok &&
        result.exitCode !== 0 &&
        /ENOENT|No such file or directory/i.test(`${result.stderr}\n${result.stdout}`)
      ) {
        return {
          ...result,
          hint: "A data file was missing. Use the exact sandboxFile path from the read tool's result (or run ls data). If the data was never fetched, call the read tool first, wait for its result, then run this command again.",
        };
      }
      return result;
    },
  }),

  saveMemory: tool({
    description:
      "Save ONE short note to the admin's persistent memory file for future conversations: an employee preference, " +
      "a correction, or business context. Only save what the employee asked you to remember or clearly corrected. " +
      "Never save store figures (they change and must be re-read), passwords, keys or customer details.",
    inputSchema: z.object({
      note: z.string().min(3).max(300).describe("One sentence to remember."),
    }),
    execute: async ({ note }) => {
      try {
        const saved = await appendMemory(note);
        return saved.ok ? { ok: true, saved: note } : { ok: false, error: saved.error };
      } catch {
        // The step was retried and still failed. The memory file was not changed.
        return { ok: false, error: "The memory could not be saved right now. Nothing was changed; ask the employee to try again later." };
      }
    },
  }),
};
