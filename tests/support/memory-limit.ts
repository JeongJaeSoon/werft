// Loaded before every `bun test` run (bunfig.toml `[test] preload`): a run that
// takes more memory than the limit ends as a failure that names its test file.
//
// The watch is a thread of its own (memory-watch.ts). A timer here, and bun's
// own test timeout, wait for the code that is running, so neither stops a loop
// that never yields: a failed `toEqual` on a list of DOM elements printed them
// until the process held 196 GB.
import { afterAll } from "bun:test";

// Twice what the fullest file of the suite takes (tests/architecture.test.ts,
// about 6 GB), and under the 16 GB of a CI runner.
const LIMIT_MB = Number(process.env.TEST_MEMORY_LIMIT_MB || 12_288);

const watch = new Worker(new URL("./memory-watch.ts", import.meta.url).href);
watch.postMessage({ limitMb: LIMIT_MB });

// A test file is resolved right before it loads, so this also names one that
// never gets to its first test. Resolving itself is left to bun.
Bun.plugin({
  name: "memory-limit",
  setup(build) {
    build.onResolve({ filter: /\.(test|web|scene)\.tsx?$/ }, () => {
      watch.postMessage({ file: Bun.main });
      return undefined;
    });
  },
});

afterAll(() => {
  const peak = Math.round(process.resourceUsage().maxRSS / 1024);
  console.log(`peak memory: ${peak} MB of ${LIMIT_MB} MB`);
});
