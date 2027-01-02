/**
 * Proof binding (standard `deploy.md` rule 2, `release-contract.md` rule 7): a passed full gate stands for a release
 * only when FIVE things are the same as when it passed: the product tree, the gate config, the lockfile, the
 * toolchain of the machine and the Kit version. Otherwise the gate runs again (its step cache keeps the passes whose
 * own inputs did not change, so a re-proof of an unchanged tree on a new toolchain costs the steps, not a guess).
 *
 * The tree hash already covers tracked config, lockfiles and the vendored kit; they are named again on their own so
 * `kit release plan` can say WHICH part differs from the last recorded proof. The toolchain is not in the tree:
 * `bun <version> <os>-<arch>` of this machine plus the host's `KIT_TOOLCHAIN` (e.g. an Xcode version), so passes of
 * different machines or tool versions never stand for each other.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileHash, listFiles, sha256 } from "../../gates/src/files.ts";

export interface ProofParts {
  gate: string;
  tree: string;
  gateConfig: string;
  lock: string;
  toolchain: string;
  kit: string;
}

const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];
const PARTS: (keyof ProofParts)[] = ["gate", "tree", "gateConfig", "lock", "toolchain", "kit"];

/** This machine's toolchain as it enters the proof key. */
export function toolchainKey(env: Record<string, string | undefined> = process.env): string {
  const extra = env.KIT_TOOLCHAIN?.trim();
  return [`bun ${Bun.version}`, `${process.platform}-${process.arch}`, ...(extra ? [extra] : [])].join("; ");
}

/** Hash of every non-ignored file of the working tree (committed or not). */
export function treeHash(root: string): string {
  const files = listFiles(root).sort();
  return sha256(files.map((f) => `${f} ${fileHash(root, f)}`).join("\n"));
}

const hashFiles = (root: string, files: string[]) =>
  sha256(
    files
      .filter((f) => existsSync(join(root, f)) && statSync(join(root, f)).isFile())
      .map((f) => `${f} ${fileHash(root, f)}`)
      .join("\n"),
  );

/** The gate's config: kit.config.ts and the installed packs' gate lists (pack.json). */
function gateConfigHash(root: string): string {
  const packs = join(root, ".kit", "packs");
  const packFiles = existsSync(packs)
    ? readdirSync(packs)
        .sort()
        .map((id) => join(".kit", "packs", id, "pack.json"))
    : [];
  return hashFiles(root, ["kit.config.ts", "kit.config.js", "kit.config.json", ...packFiles]);
}

/** Kit version of the tree: the manifest's kit commit (else version), or `-` outside a product. */
export function kitVersion(root: string): string {
  try {
    const m = JSON.parse(readFileSync(join(root, ".kit", "manifest.json"), "utf8")) as {
      kit?: { commit?: string; version?: string };
    };
    return m.kit?.commit || m.kit?.version || "-";
  } catch {
    return "-";
  }
}

export function proofParts(
  root: string,
  gate: string,
  tree = treeHash(root),
  env: Record<string, string | undefined> = process.env,
): ProofParts {
  return {
    gate,
    tree,
    gateConfig: gateConfigHash(root),
    lock: hashFiles(root, LOCKFILES),
    toolchain: toolchainKey(env),
    kit: kitVersion(root),
  };
}

/** The proof key: every part, in a fixed order. */
export function proofKey(parts: ProofParts): string {
  // v3: the full gate's own key is written only by a run in which every step passed; a record of an older key (an
  // --affected pass could be one) never matches
  return sha256(`gate-proof-v3\n${PARTS.map((k) => `${k}=${parts[k]}`).join("\n")}`);
}

/** Names of the parts that differ between two proofs (`gate` and `tree` included). */
export function proofDiff(a: ProofParts, b: ProofParts): string[] {
  return PARTS.filter((k) => a[k] !== b[k]);
}

/**
 * Complete full-gate proofs of this user on this machine, whatever clone the gate ran in. A proof key names the whole
 * tree, the gate config, the lockfile, the toolchain and the Kit, so a key found here is a pass of exactly the tree
 * that asks; `kit release run` reads it (a merged head gated in a working clone is the same tree as the release
 * checkout at that commit, and the release once ran the whole gate again for 7 minutes). One directory per user
 * (`KIT_GATE_PROOFS`, default the user's state dir; `0` = off): another user's passes never stand for this one's.
 */
const SHARED_MAX = 500;

export function proofStoreDir(env: Record<string, string | undefined> = process.env): string | null {
  const set = env.KIT_GATE_PROOFS?.trim();
  if (set === "0" || set === "off") return null;
  const base = set || join(env.XDG_STATE_HOME?.trim() || join(env.HOME || homedir(), ".local", "state"), "kit");
  return join(base, "gate-proofs", String(process.getuid?.() ?? "default"));
}

/** The store is a real directory of this user that nobody else can write. */
function ownStore(dir: string): boolean {
  try {
    const st = lstatSync(dir);
    const uid = process.getuid?.();
    return st.isDirectory() && (uid === undefined || st.uid === uid) && (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/** Keep a complete full-gate proof for other clones of this user. Best effort: a store that cannot be used is no error. */
export function shareProof(
  key: string,
  parts: ProofParts,
  env: Record<string, string | undefined> = process.env,
): void {
  const dir = proofStoreDir(env);
  if (!dir || !/^[0-9a-f]{64}$/.test(key)) return;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!ownStore(dir)) return;
    writeFileSync(join(dir, `${key}.json`), `${JSON.stringify({ proof: parts, at: new Date().toISOString() })}\n`, {
      mode: 0o600,
    });
    const names = readdirSync(dir).filter((n) => /^[0-9a-f]{64}\.json$/.test(n));
    if (names.length <= SHARED_MAX) return;
    const byAge = names
      .map((name) => ({ name, t: statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
      .sort((a, b) => b.t - a.t);
    for (const { name } of byAge.slice(SHARED_MAX)) rmSync(join(dir, name), { force: true });
  } catch {}
}

/** True when this user recorded a complete full-gate proof under `key` in any clone on this machine. */
export function hasSharedProof(key: string, env: Record<string, string | undefined> = process.env): boolean {
  const dir = proofStoreDir(env);
  if (!dir || !/^[0-9a-f]{64}$/.test(key) || !ownStore(dir)) return false;
  try {
    // this user's own regular file: a link or another user's file put into the store is no record
    const st = lstatSync(join(dir, `${key}.json`));
    const uid = process.getuid?.();
    if (!st.isFile() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) return false;
    const rec = JSON.parse(readFileSync(join(dir, `${key}.json`), "utf8")) as { proof?: ProofParts };
    // the record names its own parts: a file put there under another key is no proof
    return Boolean(rec.proof) && proofKey(rec.proof as ProofParts) === key;
  } catch {
    return false;
  }
}
