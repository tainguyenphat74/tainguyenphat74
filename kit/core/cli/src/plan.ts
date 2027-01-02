import { existsSync } from "node:fs";
import { join } from "node:path";
import { formatterSkips } from "./formatter-ignore.ts";
import { hashFile, readJson } from "./fsx.ts";
import { git } from "./git.ts";
import { type Kit, moduleFiles, SKILLS } from "./kitsource.ts";
import { packsDir } from "./lanes.ts";
import { type ManagedItem, syncManaged } from "./managed.ts";
import { type FileState, fileState, type Manifest, sameLayoutFree } from "./manifest.ts";
import { type Change, NOTES_DIR, noteVersions, readReleaseNotes } from "./release-notes.ts";
import { KitError } from "./result.ts";
import { compareVersions, versionsBetween } from "./semver.ts";
import { thinUses, vendoredFiles } from "./thin.ts";

/**
 * Who handles a change: `script` (done by --apply-pristine), `agent` (re-apply the intent by hand), `human`
 * (touches db/env/secrets), `optional` (opt-in, e.g. a new pack), `not-applicable` (nothing of it is installed).
 */
export type ChangeAction = "script" | "agent" | "human" | "optional" | "not-applicable";

export interface PlannedChange extends Change {
  release: string;
  action: ChangeAction;
  note: string;
}

export interface PlannedFile {
  path: string;
  module: string;
  local: FileState | "absent";
  upstream: "changed" | "unchanged" | "removed" | "new";
  action: "replace" | "add" | "remove" | "none" | "agent";
  /** Hash of the file in the target kit; null when the target no longer ships it. */
  hash: string | null;
  /** The file in the target kit checkout. */
  source: string | null;
}

export interface Plan {
  from: string;
  to: string;
  releases: string[];
  changes: PlannedChange[];
  files: PlannedFile[];
  managed: ManagedItem[];
  /** Modules the repo has after the update. */
  modules: string[];
}

function planFile(
  root: string,
  module: string,
  path: string,
  installed?: string,
  target?: { hash: string; abs: string },
  /** the Kit's full file at this path when the target is a stub of it (thin vendoring) */
  real?: string,
) {
  const base = { path, module, hash: target?.hash ?? null, source: target?.abs ?? null };
  const current = hashFile(join(root, path));
  if (installed === undefined) {
    // New upstream. A different file already sitting at that path is the product's own: leave it to the agent.
    if (current === null) return { ...base, local: "absent", upstream: "new", action: "add" } as PlannedFile;
    const same = current === target?.hash;
    return {
      ...base,
      local: same ? "pristine" : "customized",
      upstream: "new",
      action: same ? "none" : "agent",
    } as PlannedFile;
  }
  const local = fileState(root, path, installed);
  // a formatter ran over the Kit's file (layout only): put the Kit's bytes back, nothing for an agent. A full copy
  // behind a stub always (the stub is format-stable); any other file only where the product's formatter skips it
  const mine = join(root, path);
  const layoutOnly = () =>
    (!!real && sameLayoutFree(mine, real)) ||
    (formatterSkips(root, path) && sameLayoutFree(mine, (target as { abs: string }).abs));
  if (local === "customized" && target && current !== target.hash && layoutOnly()) {
    const upstream = target.hash === installed ? "unchanged" : "changed";
    return { ...base, local: "pristine", upstream, action: "replace" } as PlannedFile;
  }
  // a re-wrapped command stub counts as pristine: its bytes still have to become the target's
  if (local === "pristine" && target && current !== installed && current !== target.hash)
    return {
      ...base,
      local,
      upstream: target.hash === installed ? "unchanged" : "changed",
      action: "replace",
    } as PlannedFile;
  if (!target) {
    const action = local === "pristine" ? "remove" : local === "customized" ? "agent" : "none";
    return { ...base, local, upstream: "removed", action } as PlannedFile;
  }
  if (target.hash === installed) return { ...base, local, upstream: "unchanged", action: "none" } as PlannedFile;
  if (local === "pristine") return { ...base, local, upstream: "changed", action: "replace" } as PlannedFile;
  // Customized to exactly what upstream now ships: nothing left to do.
  const action = current === target.hash ? "none" : "agent";
  return { ...base, local, upstream: "changed", action } as PlannedFile;
}

function planFiles(root: string, manifest: Manifest, kit: Kit, modules: string[]): PlannedFile[] {
  const files: PlannedFile[] = [];
  // thin vendoring: one snapshot of the package entry points in use for the whole plan
  const uses = thinUses(kit, root, manifest, modules);
  for (const id of modules) {
    const installed = manifest.modules[id]?.files ?? {};
    const upstream = new Map<string, { hash: string; abs: string }>();
    // thin vendoring: a linked module ships only stubs at its entry points (pristine copies go, customized ones to the
    // agent)
    if (kit.modules.includes(id))
      for (const file of vendoredFiles(kit, id, manifest.kit.vendor, uses, manifest.kit.fromPin))
        upstream.set(file.rel, { hash: hashFile(file.abs) ?? "", abs: file.abs });
    // thin vendoring: the full file behind a stub, so a full copy a formatter re-wrapped is not read as customized
    const real = new Map<string, string>(
      manifest.kit.vendor === "sdk" && kit.modules.includes(id) ? moduleFiles(kit, id).map((f) => [f.rel, f.abs]) : [],
    );
    for (const path of [...new Set([...Object.keys(installed), ...upstream.keys()])].sort()) {
      const target = upstream.get(path);
      files.push(
        planFile(root, id, path, installed[path], target, real.get(path) !== target?.abs ? real.get(path) : undefined),
      );
    }
  }
  return files;
}

// Published notes with missing module scopes. Correct them for commit-based patch editions without changing
// historical note files or changing which approvals the default updater asks for.
const PATCH_HOST_NOTES = new Map([
  ["0.2.0-buildq-undersized-owner", "buildq-server"],
  ["0.2.0-watch-monitors-host-downtime", "watch-server"],
]);

function patchNoteScope(change: Change): Change {
  const service = PATCH_HOST_NOTES.get(change.id);
  return {
    ...change,
    modules: service && change.modules.length === 0 ? [service] : change.modules.map((id) => id.replace(/^core\//, "")),
  };
}

/**
 * A `platform` note that names no pack and no module describes the Kit's own services or host tools (their notes were
 * written in that shape). A product holds no scaffold of it: it is work only for a repository that deploys the named
 * service (`services/<id>` in its intent or verify lines, installed as module `<id>-server`) and for the platform
 * repository, which installs the host side. Everywhere else the note stayed "pending" for good, in every product.
 * A breaking note or one that touches db, env or secrets is never dropped this way.
 */
export function appliesNowhere(
  change: Pick<Change, "class" | "modules" | "platforms" | "intent" | "verify" | "touches" | "breaking" | "optIn">,
  manifest: Manifest,
): boolean {
  if (change.class !== "platform" || change.platforms?.length || change.modules?.length) return false;
  if (change.breaking || Object.values(change.touches ?? {}).some(Boolean)) return false;
  if (manifest.kind === "platform") return false;
  const text = `${change.intent ?? ""} ${(change.verify ?? []).join(" ")}`;
  const services = [...text.matchAll(/\bservices\/([a-z0-9][a-z0-9-]*)/g)].map((m) => m[1] as string);
  return !services.some((id) => manifest.modules[`${id}-server`] || manifest.modules[id]);
}

function classify(
  change: Change,
  manifest: Manifest,
  files: PlannedFile[],
  managed: ManagedItem[],
  patchNotes: boolean,
  replacedPlatforms: ReadonlySet<string>,
) {
  const installedPlatforms = change.platforms.filter((id) => manifest.platforms[id]);
  const needsAgent = (modules: string[]) => files.some((f) => f.action === "agent" && modules.includes(f.module));
  const decide = (): [ChangeAction, string] => {
    const replaced = change.platforms.filter((id) => replacedPlatforms.has(id) && !manifest.platforms[id]);
    if (replaced.length) return ["agent", `review the intent for replaced platforms: ${replaced.join(", ")}`];
    if (change.class === "platform" && change.optIn && installedPlatforms.length === 0)
      return ["optional", `opt-in: kit add platform ${change.platforms[0] ?? "<id>"}`];
    if (change.platforms.length && installedPlatforms.length === 0)
      return ["not-applicable", `platform not installed: ${change.platforms.join(", ")}`];
    if (change.class === "core") {
      // Commit-based patch notes also cover modules the same update is about to install.
      const installed = change.modules.filter(
        (id) => manifest.modules[id] || (patchNotes && files.some((file) => file.module === id && file.hash !== null)),
      );
      if (change.modules.length && installed.length === 0)
        return ["not-applicable", `module not installed: ${change.modules.join(", ")}`];
      return needsAgent(installed)
        ? ["agent", "customized or deleted core files need the intent re-applied"]
        : ["script", ""];
    }
    if (change.class === "agents") {
      const missing = managed.some((item) => item.state === "missing");
      return needsAgent([SKILLS]) || missing
        ? ["agent", "customized skills or missing managed blocks"]
        : ["script", ""];
    }
    // Editions opt in via patchNotesByCommit. An existing pack's feature is not a request to add the pack again.
    if (
      patchNotes &&
      change.class === "platform" &&
      installedPlatforms.length &&
      change.optIn &&
      !change.breaking &&
      !Object.values(change.touches).some(Boolean)
    )
      return ["optional", "opt-in feature: apply the intent only if requested"];
    if (appliesNowhere(change, manifest))
      return [
        "not-applicable",
        "names no pack or module: a Kit service or host change, nothing of it is installed here",
      ];
    return ["agent", "scaffold code is never synced; apply the intent where it makes sense"];
  };
  const [action, note] = decide();
  const touched = Object.entries(change.touches)
    .filter(([, yes]) => yes)
    .map(([what]) => what);
  // An opt-in setting (touches env only) changes nothing until someone sets it: optional, not a stop for every repo.
  // db and secrets still stop (secrets.md rule 5).
  if (
    touched.length &&
    change.optIn &&
    touched.every((what) => what === "env") &&
    action !== "not-applicable" &&
    action !== "optional"
  )
    return { action: "optional" as const, note: "opt-in setting (env): nothing changes until someone sets it" };
  if (touched.length && action !== "not-applicable" && action !== "optional")
    return { action: "human" as const, note: `touches ${touched.join(", ")}: a human must approve` };
  return { action, note };
}

/**
 * Note ids of release `version` as they were at `commit` of the kit checkout (`notes/<id>.json` files and the legacy
 * `changes.json`). Null when the checkout lacks that commit: then no note of the same version is offered (as before).
 */
export function notesAt(kitRoot: string, commit: string, version: string): Set<string> | null {
  if (!/^[0-9a-f]{7,40}$/.test(commit) || !git(["cat-file", "-e", `${commit}^{commit}`], kitRoot).ok) return null;
  const dir = `releases/${version}`;
  const ids = new Set<string>();
  // either layout at that commit: flat notes/ (lanes) or releases/<version>/
  const listed = git(
    ["ls-tree", "-r", "--name-only", commit, "--", `${dir}/notes`, `${dir}/changes`, NOTES_DIR],
    kitRoot,
  );
  for (const path of listed.out.split("\n")) {
    const id = path.endsWith(".json") ? (path.split("/").pop()?.slice(0, -5) ?? "") : "";
    if (id && (!path.startsWith(`${NOTES_DIR}/`) || id.startsWith(`${version}-`))) ids.add(id);
  }
  const legacy = git(["show", `${commit}:${dir}/changes.json`], kitRoot);
  if (legacy.ok) {
    try {
      for (const note of (JSON.parse(legacy.out) as { changes?: { id: string }[] }).changes ?? []) ids.add(note.id);
    } catch {}
  }
  return ids;
}

/** Prove which notes in the installed minor line the product has already seen. */
function patchNotesAt(kit: Kit, installed: Manifest["kit"], baseline: string): Set<string> {
  // An extracted tree nested in a product must not accidentally use the product's Git history.
  if (existsSync(join(kit.root, ".git"))) {
    const recorded = notesAt(kit.root, installed.commit, baseline);
    if (recorded) return recorded;
    const tag = `refs/tags/${installed.tagPrefix}${installed.version}^{commit}`;
    const tagged = git(["rev-parse", "--verify", "--end-of-options", tag], kit.root);
    const fromTag = tagged.ok ? notesAt(kit.root, tagged.out, baseline) : null;
    if (fromTag) return fromTag;
  }
  throw new KitError(
    `cannot verify which notes were installed with ${installed.version}; use a kit Git checkout with the installed commit or tag`,
  );
}

/** Everything `kit update` needs to know, computed without writing anything. */
export function buildPlan(root: string, manifest: Manifest, kit: Kit, replacedPlatforms: string[] = []): Plan {
  const from = manifest.kit.version;
  const releases = versionsBetween(noteVersions(kit.root), from, kit.version);
  const required = Object.keys(manifest.platforms).flatMap((id) => {
    const pack = join(packsDir(kit.root), id, "pack.json");
    return existsSync(pack) ? (readJson<{ requires?: { modules?: string[] } }>(pack).requires?.modules ?? []) : [];
  });
  const base = manifest.kind === "platform" ? kit.platformModules : kit.baseModules;
  const modules = [
    ...new Set([...Object.keys(manifest.modules), ...base, ...required.filter((id) => kit.modules.includes(id))]),
  ].sort();
  const files = planFiles(root, manifest, kit, modules);
  const managed = syncManaged(kit, root, manifest, false);
  const done = new Set([...manifest.changes.applied, ...Object.keys(manifest.changes.skipped)]);
  // Notes of the installed version added after the installed commit are changes too: a newer commit of that version,
  // or a newer version whose predecessor still got notes after this product's commit (a branch merged after a tag).
  // A version with no notes directory of its own (a patch tag of the line, naming.md rule 11) reads the line's x.y.0
  // notes by commit too.
  const line = `${from.split(".").slice(0, 2).join(".")}.0`;
  // installed from a patch tag of a line (naming.md rule 11): no notes directory of its own; the line's notes by commit
  const crossesLine = kit.version.split(".").slice(0, 2).join(".") !== line.slice(0, -2);
  const patchTag = (kit.lineTag === true || crossesLine) && !noteVersions(kit.root).includes(from);
  const baseline = kit.patchNotesByCommit || patchTag ? line : from;
  let baselineNotes: Change[] | undefined;
  let known: Set<string> | null = null;
  if (kit.patchNotesByCommit || patchTag) {
    baselineNotes = readReleaseNotes(kit.root, baseline);
    if (baselineNotes.length) known = patchNotesAt(kit, manifest.kit, baseline);
  } else if (compareVersions(kit.version, from) >= 0 && kit.commit !== manifest.kit.commit) {
    known = notesAt(kit.root, manifest.kit.commit, from);
  }
  if (known) {
    baselineNotes ??= readReleaseNotes(kit.root, baseline);
    if (baselineNotes.some((n) => !known?.has(n.id))) releases.unshift(baseline);
  }
  const replaced = new Set(replacedPlatforms);
  const changes = releases.flatMap((release) =>
    ((release === baseline ? baselineNotes : undefined) ?? readReleaseNotes(kit.root, release))
      .filter((change) => !done.has(change.id) && !(release === baseline && known?.has(change.id)))
      .map((change) => (kit.patchNotesByCommit ? patchNoteScope(change) : change))
      .map((change) => ({
        ...change,
        release,
        ...classify(change, manifest, files, managed, kit.patchNotesByCommit === true, replaced),
      })),
  );
  return { from, to: kit.version, releases, changes, files, managed, modules };
}

/** The plan as command output: counts for everything, details only where something happens. */
export function planData(plan: Plan): Record<string, unknown> {
  const paths = (action: PlannedFile["action"]) => plan.files.filter((f) => f.action === action).map((f) => f.path);
  const known = plan.files.filter((f) => f.upstream !== "new");
  const count = (state: string) => known.filter((f) => f.local === state).length;
  const byAction = (action: ChangeAction) => plan.changes.filter((c) => c.action === action).length;
  return {
    from: plan.from,
    to: plan.to,
    releases: plan.releases,
    summary: {
      script: byAction("script"),
      agent: byAction("agent"),
      human: byAction("human"),
      optional: byAction("optional"),
      notApplicable: byAction("not-applicable"),
    },
    // notes of modules and packs the repo does not have are only counted (summary.notApplicable), never listed
    changes: plan.changes.filter((c) => c.action !== "not-applicable"),
    files: {
      counts: { pristine: count("pristine"), customized: count("customized"), deleted: count("deleted") },
      replace: paths("replace"),
      add: paths("add"),
      remove: paths("remove"),
      agent: plan.files
        .filter((f) => f.action === "agent")
        .map(({ path, module, local, upstream }) => ({ path, module, local, upstream })),
      customized: known.filter((f) => f.local === "customized").map((f) => f.path),
      deleted: known.filter((f) => f.local === "deleted").map((f) => f.path),
    },
    managed: plan.managed.filter((item) => item.state !== "unchanged"),
  };
}
