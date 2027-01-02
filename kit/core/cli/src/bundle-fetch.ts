/**
 * `kit update --fetch`: a kit handed out as a git bundle downloads the newer bundle itself. Off unless the kit's
 * `kit.json` names a `bundleUrl` (copied to `kit.bundleUrl` of the manifest) next to its `latestReleaseUrl`.
 *
 * Contract of the server: `POST <bundleUrl>` with JSON `{ key, file: "bundle" }` (the licence key of env
 * `KIT_LICENSE_KEY`, sent only to an origin of licence-trust.ts; seat headers of seat-session.ts) answers 200 with the
 * bundle and its SHA-256 in `x-content-sha256`. Nothing else is sent and the key is never printed.
 *
 * The file at `kit.upstream` is replaced in one rename, only after the download has the announced hash, holds the
 * announced version and still has every tag of the old file unchanged. Every failure keeps the old file and is an
 * answer, never an exception: an update goes on with what is there. None of this proves who made the bundle. The
 * release signature does (release-sign.ts): `kit update` checks it on the checked-out tree, before any code of it
 * runs, whatever way the bundle came.
 */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { tryReadJson } from "./fsx.ts";
import { expandHome, git } from "./git.ts";
import { checkLatestRelease, updateCheckUrl } from "./latest-release.ts";
import { licenceOriginProblem } from "./licence-trust.ts";
import { LICENSE_KEY_ENV } from "./license.ts";
import type { Manifest } from "./manifest.ts";
import { seatHeaders, seatHint } from "./seat-session.ts";
import { isVersion, sortVersions } from "./semver.ts";

/** Replaced in tests: no real network. */
export const bundleFetchDeps = {
  fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};

/** How long a fetch may take: asked for by name, and as the first step of `--plan` (a job's precheck waits on it). */
export const FETCH_MS = { asked: 15 * 60_000, plan: 60_000 };
const MAX_BYTES = 1024 ** 3;

export type BundleFetch =
  /** Nothing asked: not configured, turned off, `--offline`, `--dry-run`, or a target or address the owner named. */
  | { state: "off"; why: string }
  | { state: "current"; version: string }
  | { state: "fetched"; from: string | null; to: string }
  /** A newer version may exist and the old file stays. */
  | { state: "kept"; version: string | null; why: string };

/** `bundleUrl` of a kit checkout's `kit.json` (an http(s) URL), or undefined: the default. */
export function kitBundleUrl(kitRoot: string): string | undefined {
  const url = tryReadJson<{ bundleUrl?: unknown }>(join(kitRoot, "kit.json"))?.bundleUrl;
  return typeof url === "string" && /^https?:\/\//.test(url) ? url : undefined;
}

/** One line for people; null when there is nothing to say (off, up to date). */
export function bundleLine(result: BundleFetch): string | null {
  if (result.state === "fetched") return `update bundle: downloaded ${result.to}`;
  if (result.state === "kept") return `update bundle: not downloaded, the one on this machine stays (${result.why})`;
  return null;
}

/** An expected end of a fetch: its message becomes `why`. */
class Kept extends Error {}

/** `refs/tags/*` -> object id of a bundle file. */
function bundleTags(file: string): Map<string, string> {
  const run = git(["bundle", "list-heads", file]);
  if (!run.ok) throw new Kept(`${file} cannot be read as a git bundle`);
  return new Map(
    run.out.split("\n").flatMap((line) => {
      const [, id, ref] = /^([0-9a-f]+) (refs\/tags\/\S+)$/.exec(line) ?? [];
      return id && ref ? [[ref, id] as const] : [];
    }),
  );
}

/** Every object of the bundle is there and whole: `list-heads` reads its first lines only, a clone reads all of it. */
function checkWhole(file: string): void {
  const dir = mkdtempSync(join(tmpdir(), "kit-bundle-"));
  try {
    if (!git(["clone", "--quiet", "--bare", file, join(dir, "all.git")]).ok)
      throw new Kept("the download is not a complete git bundle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const newest = (tags: Map<string, string>, prefix: string): string | null =>
  sortVersions(
    [...tags.keys()]
      .map((ref) => ref.slice("refs/tags/".length))
      .flatMap((tag) => (tag.startsWith(prefix) ? tag.slice(prefix.length) : []))
      .filter(isVersion),
  ).at(-1) ?? null;

/** What went wrong, by code or name only: a message could repeat what was sent. */
const reasonOf = (error: unknown): string => {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : error instanceof Error ? error.name : "unknown error";
};

/**
 * One fetch at a time per bundle: an exclusive lock on `<file>.lock`, waited for until `deadline`. Returns the release,
 * or null when still taken. SQLite holds it as a lock of the operating system, so a killed process frees it and the
 * empty file may stay.
 */
async function takeLock(lock: string, deadline: number): Promise<(() => void) | null> {
  const db = new Database(lock, { create: true });
  for (;;) {
    try {
      db.exec("BEGIN EXCLUSIVE");
      return () => db.close();
    } catch (error) {
      const busy = String((error as { code?: unknown }).code).startsWith("SQLITE_BUSY");
      if (!busy || Date.now() >= deadline) {
        db.close();
        if (busy) return null;
        throw error;
      }
    }
    await Bun.sleep(200);
  }
}

/** Why an answer other than 200 gives no bundle. Its body is not read: nothing from it is repeated. */
function refusal(response: Response): string {
  const { status } = response;
  if ((status >= 300 && status < 400) || response.type === "opaqueredirect")
    return "the download server answered with a redirect, which the kit does not follow";
  if (status === 401 && response.headers.get("x-kit-seat") === "login")
    return "the download server wants a seat login on this machine: run kit login --email <your address> once";
  if (status === 401 || status === 403)
    return `the download server refused the licence key (HTTP ${status}): check it with kit license check`;
  return `the download server answered HTTP ${status}; try again later`;
}

/** The download to `part`; throws Kept unless it is complete and has the announced hash. */
async function download(url: string, key: string, part: string, deadline: number): Promise<void> {
  const response = await bundleFetchDeps.fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/octet-stream",
      "user-agent": "kit",
      ...(await seatHeaders(url)),
    },
    body: JSON.stringify({ key, file: "bundle" }),
    // A redirect would carry the key to another address: never followed.
    redirect: "manual",
    signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Kept(refusal(response));
  }
  const hint = seatHint(url, response);
  if (hint) console.error(hint);
  const announced = response.headers.get("x-content-sha256")?.toLowerCase() ?? "";
  const hash = createHash("sha256");
  const fd = openSync(part, "w");
  try {
    let bytes = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) throw new Kept("the download is larger than any update bundle");
      hash.update(chunk);
      for (let at = 0; at < chunk.byteLength; ) at += writeSync(fd, chunk, at);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (!/^[0-9a-f]{64}$/.test(announced) || hash.digest("hex") !== announced)
    throw new Kept("the download is damaged or incomplete: its SHA-256 is not the one the server announced");
}

/**
 * Brings the bundle at `kit.upstream` to the newest release. Null when the kit names no `bundleUrl`: nothing is read,
 * asked or said. Never throws.
 */
export async function fetchBundle(
  kit: Manifest["kit"],
  options: { offline: boolean; dryRun: boolean; pinned: boolean; timeoutMs: number },
): Promise<BundleFetch | null> {
  const url = kit.bundleUrl;
  if (!url) return null;
  const latestUrl = updateCheckUrl(kit);
  if (!latestUrl) return { state: "off", why: "the update check is off" };
  if (options.offline) return { state: "off", why: "--offline" };
  if (options.dryRun) return { state: "off", why: "--dry-run" };
  if (options.pinned) return { state: "off", why: "the target of this update is named (--to, --kit)" };
  const path = expandHome(kit.upstream);
  if (kit.upstreamChosen || !isAbsolute(path) || !path.endsWith(".bundle"))
    return { state: "off", why: `updates come from ${kit.upstream}, which was chosen for this repo` };

  const deadline = Date.now() + options.timeoutMs;
  let wanted: string | null = null;
  try {
    // a link to the bundle stays a link: the file it names is replaced
    const file = existsSync(path) ? realpathSync(path) : path;
    const tagsNow = () => (existsSync(file) ? bundleTags(file) : new Map<string, string>());
    const held = newest(tagsNow(), kit.tagPrefix);
    const check = await checkLatestRelease(latestUrl, held ?? "0.0.0");
    if (!check.checked) throw new Kept("the latest version could not be read");
    wanted = check.latest.version;
    if (!check.updateAvailable) return { state: "current", version: held ?? wanted };
    const untrusted = licenceOriginProblem(url, "download server");
    if (untrusted) throw new Kept(untrusted);
    const key = process.env[LICENSE_KEY_ENV]?.trim();
    if (!key) throw new Kept(`no licence key: ${LICENSE_KEY_ENV} is not set`);

    mkdirSync(dirname(file), { recursive: true });
    const release = await takeLock(`${file}.lock`, deadline);
    if (!release) throw new Kept("another kit update is downloading it");
    const part = `${file}.part`;
    try {
      const before = tagsNow();
      const from = newest(before, kit.tagPrefix);
      // the fetch this one waited for brought it
      if (before.has(`refs/tags/${kit.tagPrefix}${wanted}`)) return { state: "current", version: from ?? wanted };
      await download(url, key, part, deadline);
      const after = bundleTags(part);
      if (!after.has(`refs/tags/${kit.tagPrefix}${wanted}`)) throw new Kept(`the download does not hold ${wanted}`);
      const changed = [...before].filter(([ref, id]) => after.get(ref) !== id).map(([ref]) => ref.slice(10));
      if (changed.length)
        throw new Kept(
          `the download changes versions this machine already has (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ", ..." : ""}): ask the seller, or replace ${kit.upstream} yourself`,
        );
      checkWhole(part);
      renameSync(part, file);
      return { state: "fetched", from, to: wanted };
    } finally {
      rmSync(part, { force: true });
      release();
    }
  } catch (error) {
    const why = error instanceof Kept ? error.message : `the download failed: ${reasonOf(error)}`;
    return { state: "kept", version: wanted, why };
  }
}
