import { posix } from "node:path";

const CHANNEL = /^kit\/packs\/channels\/([a-z0-9][a-z0-9-]*)\/adapter\.ts$/;

/**
 * The thin-vendoring stub the Kit CLI writes at a module command it leaves out (host/cli/src/thin.ts commandStubText;
 * a Kit test keeps the two identical): a product's copy may be exactly this instead of the pin's bytes.
 * Every line stays under 80 characters and in the formatter's own shape: a product formatter of any usual width
 * leaves the file alone (the earlier one-line form of about 150 characters was re-wrapped and then read as customized).
 */
export function commandStubText(rel: string): string {
  const ch = CHANNEL.exec(rel)?.[1];
  const launcher = posix.relative(posix.dirname(rel), "kit/core/config/bin/kit.ts");
  const what = ch ? `Runs \`kit channel ${ch}\`` : "Runs this command";
  return [
    "#!/usr/bin/env bun",
    '// Kit thin vendoring (kit.vendor "sdk") command stub.',
    `// ${what} of the pinned Kit revision.`,
    "// Imported instead of run: it fails (name its path to keep the real file).",
    `import { forward } from "${launcher}";`,
    "",
    `const self = "${rel}";`,
    "if (!import.meta.main) throw new Error(`${self}: a Kit command stub, run it`);",
    ...(ch
      ? [
          `const args = ["channel", "${ch}", ...process.argv.slice(2)];`,
          'forward("kit/core/cli/src/main.ts", args, false, true);',
        ]
      : ["const args = process.argv.slice(2);", "forward(self, args, false, true);"]),
    "",
  ].join("\n");
}

/** The stub as written before it was format-stable (one long line): still a stub wherever a product holds it. */
export function legacyCommandStubText(rel: string): string {
  const ch = CHANNEL.exec(rel)?.[1];
  const launcher = posix.relative(posix.dirname(rel), "kit/core/config/bin/kit.ts");
  const what = ch
    ? `runs \`kit channel ${ch}\` of the product's pinned Kit revision`
    : "runs this command of the product's pinned Kit revision";
  const call = ch
    ? `forward("kit/core/cli/src/main.ts", ["channel", "${ch}", ...process.argv.slice(2)], false, true);`
    : `forward("${rel}", process.argv.slice(2), false, true);`;
  return `#!/usr/bin/env bun\n// Kit thin vendoring (kit.vendor "sdk"): ${what}.\nimport { forward } from "${launcher}";\n\nif (!import.meta.main) throw new Error("${rel} is a Kit thin-vendoring command stub: run it, or name its path so the copy keeps it");\n${call}\n`;
}

/**
 * Code text without what a formatter decides: white space, the comma it adds before a closing bracket and the
 * parentheses it puts around an expression it wraps. Two texts equal under it differ by layout only (a regrouping
 * by parentheses alone is not seen: the comparison is only ever against the Kit's own file).
 */
export function layoutFree(text: string): string {
  return text
    .replace(/\s+/g, "")
    .replace(/,(?=[)\]}])/g, "")
    .replace(/[()]/g, "");
}

/** True when `text` is this command's stub, in the current or the earlier form, whatever a formatter did to its layout. */
export function isCommandStub(rel: string, text: string): boolean {
  const t = layoutFree(text);
  return t === layoutFree(commandStubText(rel)) || t === layoutFree(legacyCommandStubText(rel));
}
