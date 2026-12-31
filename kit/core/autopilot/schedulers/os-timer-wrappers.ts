import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Opts, Plan } from "./os-timers.ts";

const segment = (s: string) => /^[\w.-]+$/.test(s) && s !== "." && s !== "..";
const root = (o: Opts) => resolve(o.logDir, "launchd-bin");
const directory = (product: string, o: Opts) => join(root(o), `${o.scope}-${product}`);
const content = (product: string) => `#!/bin/sh\n# kit-autopilot product=${product}\nexec /bin/sh "$@"\n`;
const stat = (p: string) => lstatSync(p, { throwIfNoEntry: false });

export function wrapperPath(product: string, id: string, o: Opts): string {
  if (!segment(product) || !segment(id))
    throw new Error("os-timers: named launchd jobs need file-safe product and job IDs");
  return join(directory(product, o), id);
}

function wrapperDir(plan: Plan, o: Opts, create = false): string | undefined {
  if (!segment(plan.product)) return;
  const dir = directory(plan.product, o);
  for (const p of [root(o), dir]) {
    const s = stat(p);
    if (!s && !create) return;
    if (!s) mkdirSync(p, { mode: 0o755 });
    else if (!s.isDirectory()) throw new Error(`os-timers: not a real launchd wrapper directory: ${p}`);
  }
  return dir;
}

function matches(p: string, body: string, s = stat(p)): boolean {
  return !!s?.isFile() && s.size === Buffer.byteLength(body) && readFileSync(p, "utf8") === body;
}

function state(p: string, body: string): "missing" | "differs" | "ok" {
  const s = stat(p);
  if (!s) return "missing";
  return (s.mode & 0o7777) === 0o755 && matches(p, body, s) ? "ok" : "differs";
}

export function staleWrappers(plan: Plan, o: Opts): string[] {
  const dir = wrapperDir(plan, o);
  if (!dir) return [];
  const body = content(plan.product);
  const keep = new Set(plan.wrappers);
  return readdirSync(dir)
    .map((name) => join(dir, name))
    .filter((p) => !keep.has(p) && matches(p, body));
}

export function wrapperDrift(plan: Plan, o: Opts): string[] {
  const dir = wrapperDir(plan, o);
  const body = content(plan.product);
  return (plan.wrappers ?? []).flatMap((p) => {
    const s = dir ? state(p, body) : "missing";
    return s === "ok" ? [] : [`${s} ${p}`];
  });
}

export function installWrappers(plan: Plan, o: Opts): string[] {
  if (!plan.wrappers?.length) return [];
  wrapperDir(plan, o, true);
  const body = content(plan.product);
  const changed: string[] = [];
  for (const p of plan.wrappers) {
    if (state(p, body) === "ok") continue;
    // Replace the directory entry atomically; do not write through links or leave a running job without its script.
    const tmp = mkdtempSync(join(dirname(p), ".install-"));
    try {
      const file = join(tmp, "wrapper");
      writeFileSync(file, body);
      chmodSync(file, 0o755);
      renameSync(file, p);
      changed.push(`wrote ${p}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return changed;
}
