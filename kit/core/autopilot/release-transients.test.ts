import { expect, test } from "bun:test";
import { environmental, handoffOf } from "./src/asks.ts";
import type { Exec, RunRecord } from "./src/types.ts";
import { patientFetch } from "./src/util.ts";

const run = (outcome: string, detail: string) =>
  ({
    run_id: "R1",
    kind: "blog",
    status: "failed",
    outcome,
    detail,
    action: "",
    started_at: 0,
  }) as unknown as RunRecord;

// Details of real failures (names changed) that were run again as "a failure of the machine" and failed the same way.
const REAL: [detail: string, outcome: string][] = [
  [
    "KIT_RELEASE_LOCK=/run/lock/acme-release.lock KIT_RELEASE_LOCK_WAIT_S=5400 bash kit/core/autopilot/scripts/from-main-checkout.sh bash ops/release.sh production --only site exit 1",
    "deploy_failed",
  ],
  [
    "KIT_RELEASE_LOCK=/run/lock/acme-release.lock bash ops/release.sh production exit 4 (refused, nothing changed) · said: lock file is out of date",
    "deploy_failed",
  ],
  ["gate full failed: network:test, web:lock", "gate_failed"],
  ["hold: exit 75 is not a counted release exit (0, 3, 4, 5): kit release reconcile", "deploy_failed"],
  ["sh autopilot/release.sh exit 1 · said: site-sync: changelog: commands changed; network lock", "deploy_failed"],
];
test("a failure is the machine's by its exit code or the runner's words, never by words of the command it ran", () => {
  for (const [detail, outcome] of REAL) {
    expect([detail, environmental(run(outcome, detail))]).toEqual([detail, false]);
    expect(handoffOf(run(outcome, detail), null)).toBe("followup");
  }
  for (const detail of [
    "bash ops/release.sh exit 75 (transient: a resource was busy, retry later)",
    "git fetch of main: exit 128: fatal: unable to access 'https://git.example/': Failed to connect: Connection timed out",
    "git push: exit 1 (after 2 tries): error: HTTP 503",
    "another release of this product is still going (lock busy)",
    "agent command exit 1 (agent host lost the session)",
  ])
    expect([detail, environmental(run("deploy_failed", detail))]).toEqual([detail, true]);
});

test("git fetch that loses the race for a ref is tried again; every other failure is not", async () => {
  const race =
    "error: cannot lock ref 'refs/remotes/origin/main': is at c2952af101e0f0066fac47d783bee282e43b9046 but expected deb0342cefc99f969f41a14fd29adf09a75c698f";
  const tries = async (cmd: string[], stderr: string, fails: number) => {
    let n = 0;
    const exec: Exec = async () =>
      ++n <= fails ? { code: 1, stdout: "", stderr } : { code: 0, stdout: "", stderr: "" };
    return [(await patientFetch(exec, 1)(cmd)).code, n];
  };
  const fetch = ["git", "fetch", "--quiet", "origin", "main"];
  expect(await tries(fetch, race, 1)).toEqual([0, 2]);
  expect(await tries(fetch, race, 9)).toEqual([1, 3]);
  expect(await tries(fetch, "fatal: Authentication failed", 9)).toEqual([1, 1]);
  expect(await tries(["git", "push", "origin", "main"], race, 9)).toEqual([1, 1]);
});
