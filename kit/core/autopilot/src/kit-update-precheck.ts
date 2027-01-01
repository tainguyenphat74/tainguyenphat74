import { spawnSync } from "node:child_process";
import { EXIT } from "../../cli/src/result.ts";
import { isVersion } from "../../cli/src/semver.ts";
import { assertPin, kitPath } from "../../gates/src/pin.ts";
import { lastJson } from "./kit.ts";

// Opt in via the kit-update job's precheck. Only park a plan that actually requires approval;
// a locally current plan may still need the agent to fetch a newer bundle.
assertPin(import.meta.dir);
const cli = kitPath("kit/core/cli/src/main.ts");
const plan = spawnSync(process.execPath, [cli, "update", "--plan", "--json"], { encoding: "utf8", timeout: 100_000 });
const result = lastJson(plan.stdout ?? "");
if (plan.status === EXIT.ok && (result?.status === "ok" || result?.status === "action_required")) process.exit(0);

const data = result?.data;
const target = data?.to;
const humanNotes = Array.isArray(data?.changes)
  ? data.changes.flatMap((note: { id?: unknown; action?: unknown } | null) =>
      note?.action === "human" && typeof note.id === "string" && /^[a-z0-9][a-z0-9.-]*$/.test(note.id) ? [note.id] : [],
    )
  : [];
if (
  plan.status === EXIT.human &&
  result?.status === "action_required" &&
  typeof target === "string" &&
  isVersion(target) &&
  humanNotes.length
) {
  console.log(`KIT_NOTHING_WHY: Kit ${target} needs approval before updating: ${humanNotes.join(", ")}`);
  process.exit(1);
}
const code = plan.error && "code" in plan.error && typeof plan.error.code === "string" ? plan.error.code : null;
console.error(`kit-update precheck: cannot read the update plan (${code ?? plan.signal ?? `exit ${plan.status}`})`);
process.exit(2);
