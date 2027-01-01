import { afterEach } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { forgetCounting, printNodesBriefly } from "./brief-nodes.ts";

// Screens show times in the reader's zone; every run reads them from one
// zone, so a test reads the same on macOS and the CI runner. A test of
// another zone sets TZ itself and puts this one back.
process.env.TZ = "Asia/Seoul";

// Radix picks React's useLayoutEffect or a no-op once, when its module loads,
// by whether a document exists then; its portals never mount on the no-op.
// `bun test` shares modules across the files of one run, so the first file to
// load it would decide for every file after it, and a file that loads it
// without a DOM (a plain logic test of a component module) would break every
// later dialog test. Loading it here, under a window given back at once,
// makes the choice the same whatever files a run holds and in what order.
// The whole package, as the first DOM file of a full run loaded it before.
const runtime = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
  queueMicrotask,
};
GlobalRegistrator.register({ url: "https://ui.test/" });
// The runtime's timers, not the window's, as setupDom does: React's scheduler
// and others keep the timers they find while loading, and the window's die
// with it.
Object.assign(globalThis, runtime);
printNodesBriefly({ Node, Event, NodeList, HTMLCollection });
afterEach(forgetCounting);
try {
  await import("@werft-ai/ui");
} finally {
  await GlobalRegistrator.unregister();
}
