#!/usr/bin/env bun
// Offline preflight for a boxed blog session: strict, so the writer words it. The runner repairs what still slips through.
import { readFileSync } from "node:fs";
import { checkBriefsStrict } from "../src/blog-images.ts";

const dirs = process.argv.slice(2);
let images: unknown;
try {
  images = (JSON.parse(readFileSync(".autopilot/result.json", "utf8")) as { images?: unknown } | null)?.images;
} catch {
  console.error("Cannot read .autopilot/result.json as JSON");
  process.exit(1);
}
if (!Array.isArray(images) || !images.length) {
  console.error("images must be a non-empty list");
  process.exit(1);
}
const { ok, refused } = checkBriefsStrict(images, { dirs, canaries: [], env: {} });
if (refused.length) {
  console.error(refused.join("\n"));
  process.exit(1);
}
console.log(`Image brief preflight passed (${ok.length}); the runner still checks and renders the images.`);
