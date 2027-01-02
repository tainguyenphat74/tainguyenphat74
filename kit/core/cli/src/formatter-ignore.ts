import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CONFIGS = ["biome.json", "biome.jsonc"];
const configOf = (root: string): string | null => CONFIGS.map((f) => join(root, f)).find((f) => existsSync(f)) ?? null;
const IGNORE_CORE = /^([ \t]*)"!kit\/core(?:\/\*\*)?",?[ \t]*$/m;
const ignores = (text: string, dir: string) => new RegExp(`"!(?:kit|${dir})(?:/\\*\\*)?"`).test(text);

/**
 * The product formatter's ignore list gets `!kit/packs` beside its `!kit/core` (one line, once): Kit-owned pack
 * files are not the product's to format. A product formatter re-wrapped them to its own width and every one then
 * read as customized. A config without the `!kit/core` line (another formatter, a hand-made layout) is left alone.
 * Returns true when the file was (or with `write: false` would be) changed.
 */
export function ignoreKitPacks(root: string, write: boolean): boolean {
  const file = configOf(root);
  if (!file) return false;
  const text = readFileSync(file, "utf8");
  if (ignores(text, "kit/packs") || !IGNORE_CORE.test(text)) return false;
  if (write)
    writeFileSync(
      file,
      text.replace(IGNORE_CORE, (line, indent) => `${indent}"!kit/packs",\n${line}`),
    );
  return true;
}

/**
 * True when the product's formatter leaves this Kit path alone (after `ignoreKitPacks`): no formatter config, the
 * path's Kit folder on its ignore list, or the config extends the Kit's base (which turns itself off for kit/packs).
 * Only then does the update put a re-wrapped Kit file back: elsewhere the product's own lint would fail on the
 * Kit's line width.
 */
export function formatterSkips(root: string, path: string): boolean {
  const file = configOf(root);
  if (!file) return true;
  const text = readFileSync(file, "utf8");
  const dir = /^kit\/[a-z]+/.exec(path)?.[0];
  if (!dir) return false;
  if (ignores(text, dir)) return true;
  if (dir !== "kit/packs") return false;
  return IGNORE_CORE.test(text) || /kit\/core\/config\/biome\.base\.json/.test(text);
}
