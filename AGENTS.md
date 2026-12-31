# Portfolio

Read DESIGN.md before UI work. Run npm test before publishing. Use GET for visitor counter checks.

## AutopilotKit

The portfolio embeds AutopilotKit modules in `kit/core/` and agent skills in `.agents/skills/`.
The version in `package.json` must match `.kit/manifest.json`. The portfolio uses Node
for its tests and Cloudflare build. Run `bun run gate:fast` before finishing kit work.

On a licensed development machine, install Bun, set KIT_ROOT to the matching
licensed release, supply KIT_LICENSE_KEY locally and run `npm run kit:setup`.
Keep licence files, keys, bundles, caches and logs private.

## Reviewing a release

Compare the installed bundle with the official release feed at https://autopilotkit.dev/releases/latest.json.
Run bun run kit check --json after refreshing the local bundle. Follow the kit-update skill on
a separate branch. Review conflicts and run the full gate before proposing a change to the pin
and any affected portfolio files. Keep the Cloudflare build and view counter working.
Wait for owner review before merging. Cloudflare deploys master.

<!-- kit:begin rules -->
## Rules (managed by the kit; change them upstream)

Detail: `kit/core/docs/standards/<topic>.md`, read on demand.

- Merge on green `gate:full`, release with `gate:deploy` only. Never skip, mute or weaken a check. Two fix
  rounds per gate, then report (`gates.md`).
- Work on a branch, never on `main`. One DB migration per PR.
- Tests only for an essential flow, money or data-loss code, or a bug that came back (`testing.md`).
- Never print, log or commit secrets; do not read env or key files unless asked (`secrets.md`).
- `tainguyenphat74-portfolio` is this product's only id in every service. Agents never write metrics (`data-ownership.md`).
- Tracking and errors: production only, catalogue first (`tracking.md`).
- Users: reports and support mail live in the feedback service; what to build next (`support.md`,
  `product-decisions.md`, skill `kit-support`).
- Environments: `production`, `preview`, `development`, `test`, declared in `APP_ENV`. A deploy always names its
  target. Another product is used only through its `fleet.json` entry (`environments.md`).
- External tools change: check their current docs. To swap a stack layer: skill `kit-stack`.
- Editing `kit/core/`: one line in `.kit/customizations.md`, contract test green.
- How to work with the owner (act or ask, finish, clean up, report): `working-style.md`. Read `docs/lessons.md`
  first; record what cost you time there, in a package `AGENTS.md` or a skill copy (rules 21-25).
- Files under 500 lines, this file under 4 kB. English in code, commits and docs.
<!-- kit:end rules -->
