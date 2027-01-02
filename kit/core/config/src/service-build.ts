import { readFileSync } from "node:fs";

// The installer copies core/config alongside services and writes this marker in the app root. Read once at startup:
// an old process must keep reporting its own build even after the installer replaces the directory underneath it.
function installedBuild(): string | undefined {
  try {
    const marker = JSON.parse(readFileSync(new URL("../../../.kit-app.json", import.meta.url), "utf8"));
    const commit = marker.buildCommit ?? marker.commit;
    if (typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit)) return commit;
  } catch {
    // A standalone deployment or a source checkout has no installer marker.
  }
}

export const SERVICE_BUILD = installedBuild();
