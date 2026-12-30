import { defineConfig } from "./kit/core/config/src/index.ts";

const portfolioTests = {
  id: "portfolio-tests",
  run: "node --test tests/*.test.js",
  cwd: ".",
};

export default defineConfig({
  gates: {
    fast: [portfolioTests],
    full: [portfolioTests],
    deploy: [portfolioTests],
  },
});
