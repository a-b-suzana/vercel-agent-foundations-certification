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
        const saved = await saveDataset(dataset, result);
        return {
          ...result,
          sandboxFile: saved.ok ? saved.path : null,
          sandboxNote: saved.ok
            ? `Saved to ${saved.path} in the sandbox. Use bash to calculate on it.`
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
      "The sandbox has no internet. The back-office tools save their results as JSON files in data/ " +
      "(tickets.json, returns.json, stock.json, sales.json) after each call. " +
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
      const result = language === "node" ? await runAdminScript(code) : await runAdminCommand(code);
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
          hint: "A data file was missing. Call the matching read tool first (tickets, returns, stock or sales), wait for its result, then run this command again.",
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
      const saved = await appendMemory(note);
      return saved.ok ? { ok: true, saved: note } : { ok: false, error: saved.error };
    },
  }),
};
