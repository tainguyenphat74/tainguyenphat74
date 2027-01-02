# Job: update the kit

Bring this product to the newest kit release. Follow the `kit-update` skill exactly (`.agents/skills/kit-update`).

1. Only when `.kit/manifest.json` `kit` has `bundleUrl`: `kit update --fetch --json` first (it downloads the newer update
   bundle; `data.state` `kept` = it could not: name `data.why` in the report and go on with the bundle that is there).
   `kit check --json`. Already current: stop without changes (after `kept`: report the failed download, not "current").
2. `kit update --plan --json`. Any change with `touches.db`, `touches.env` or `touches.secrets`: stop and report.
3. `kit update --apply-pristine`. Do not edit pristine files by hand.
4. For each customized file: re-apply the intent of the change, keep the customization, update
   `.kit/customizations.md`.
5. One commit per change id: `kit: <change-id> <title>`. Run each change's `verify` commands.
