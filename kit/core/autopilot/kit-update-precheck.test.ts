import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const precheck = join(import.meta.dir, "src/kit-update-precheck.ts");

test("opted-in kit-update precheck skips a real approval stop, not an ordinary or unreadable plan", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-update-precheck-"));
  try {
    const cli = join(dir, "kit/core/cli/src");
    mkdirSync(cli, { recursive: true });
    writeFileSync(
      join(cli, "main.ts"),
      `if (Bun.argv.slice(2).join(" ") !== "update --plan --json") process.exit(99);
console.log(process.env.PLAN);
process.exit(Number(process.env.PLAN_CODE));\n`,
    );
    const run = (code: number, plan: unknown) => {
      const p = Bun.spawnSync([process.execPath, precheck], {
        cwd: dir,
        env: { ...process.env, KIT_PIN: "", KIT_HOME: "", PLAN_CODE: String(code), PLAN: JSON.stringify(plan) },
        stdout: "pipe",
        stderr: "pipe",
      });
      return { code: p.exitCode, out: p.stdout.toString().trim() };
    };
    const data = { to: "0.2.9", changes: [{ id: "0.2.0-migrate-widget", action: "human" }] };
    const blocked = { status: "action_required", data };
    expect(run(3, blocked)).toEqual({
      code: 1,
      out: "KIT_NOTHING_WHY: Kit 0.2.9 needs approval before updating: 0.2.0-migrate-widget",
    });
    expect(run(0, { status: "action_required", data: { ...data, changes: [{ action: "agent" }] } }).code).toBe(0);
    expect(run(0, { status: "ok", data: { upToDate: true } }).code).toBe(0);
    expect(run(3, { status: "action_required", data: {} }).code).toBe(2);
    expect(run(14, { status: "error" }).code).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
