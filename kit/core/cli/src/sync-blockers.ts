/**
 * Product files that would make the next `kit update` refuse with thin vendoring (`kit.vendor: "sdk"`): they run,
 * import or name a runner/CLI file the product no longer has (thin.ts thinBlockers). `kit gate full` reports them on the
 * change that adds them, judged by the pinned revision's own entry stubs and skills.
 */
import { type Kit, loadKit, moduleFiles, selfKitRoot } from "./kitsource.ts";
import { LINKED_MODULES } from "./lanes.ts";
import type { Manifest } from "./manifest.ts";
import { linkedFiles, thinBlockers } from "./thin.ts";

export function syncBlockers(root: string, manifest: Pick<Manifest, "kit">, kit?: Kit): string[] {
  if (manifest.kit.vendor !== "sdk") return [];
  const self = selfKitRoot();
  const from = kit ?? (self ? loadKit(self) : null);
  if (!from) return [];
  const linked = LINKED_MODULES.filter((id) => from.modules.includes(id));
  const entries = new Set(linked.flatMap((id) => linkedFiles(from, id)).map((f) => f.rel));
  const skills = new Set(
    moduleFiles(from, "skills").flatMap((f) => /^\.agents\/skills\/([^/]+)\//.exec(f.rel)?.[1] ?? []),
  );
  // the vendored copies under kit/ are the update's own work (it replaces or removes them)
  return thinBlockers(root, entries, skills).filter((b) => !b.startsWith("kit/"));
}

/** One line for the gate: what the update would refuse and what to do; null when clean. */
export function syncBlockersMessage(found: string[]): string | null {
  if (!found.length) return null;
  return (
    `the next kit update refuses these product files: ${found.join(", ")}. Run a Kit file as ` +
    "`bun kit/core/config/bin/kit.ts kit/core/...`; import SDKs by package name; a path computed from kit/core (also " +
    '`"kit/core"` followed by a comma in a list) counts, so write whole paths or read them from package.json workspaces'
  );
}
