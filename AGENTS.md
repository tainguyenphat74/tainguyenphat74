# Portfolio

Read DESIGN.md before UI work. Run npm test before publishing. Use GET for visitor counter checks.

## AutopilotKit

The public repository tracks the version in package.json and the checks in kit.config.ts.
The website, GitHub Actions and Cloudflare build use Node and work without the kit.

On a licensed development machine with Bun, set KIT_ROOT to the extracted release matching
the pin and supply KIT_LICENSE_KEY through your local environment. Run npm run kit:setup
from the project root. This checks the licence, adopts the existing site if needed, installs
the local modules and runs the fast gate. Keep the licence, kit sources, bundle and cache private.

## Reviewing a release

Compare the installed bundle with the official release feed at https://autopilotkit.dev/releases/latest.json.
Run bun run kit check --json after refreshing the local bundle. Follow the kit-update skill on
a separate branch. Review conflicts and run the full gate before proposing a change to the pin
and any affected portfolio files. Keep the Cloudflare build and view counter working.
Wait for owner review before merging. Cloudflare deploys master.
