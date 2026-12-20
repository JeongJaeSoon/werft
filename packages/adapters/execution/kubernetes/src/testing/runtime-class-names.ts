// One list of RuntimeClass values, read by the chart's render check
// (deploy/helm/render-check.ts) and the scheduler's config test: the chart
// must put in the env what the scheduler reads from the same text, and
// refuse what the scheduler refuses. Neither test can run the other's side
// (the helm job installs no packages), so each holds its side to this list.
// Imports nothing: the helm job loads it without node_modules.

/** Not a Kubernetes object name, so no name reads as it. */
export const REFUSED = "(refused)";

export type RuntimeClassNameCase = {
  /** The text a user writes, as a quoted YAML string or an env value. */
  value: string;
  /** The name the chart puts in the env, null for no entry, or REFUSED. */
  chart: string | null;
  /**
   * What the scheduler reads from the same text, where that differs: the
   * two trims differ on two characters. Either way the scheduler reads only
   * what the chart rendered, and reads each name the chart renders as itself.
   */
  scheduler?: string | null;
};

const a = (length: number) => "a".repeat(length);
const dotted253 = `${a(63)}.${a(63)}.${a(63)}.${a(61)}`;
const dotted254 = `${a(63)}.${a(63)}.${a(63)}.${a(62)}`;

export const RUNTIME_CLASS_NAME_CASES: RuntimeClassNameCase[] = [
  // Blank after the trim: no entry.
  { value: "", chart: null },
  { value: "   ", chart: null },
  { value: "\t\n", chart: null },
  { value: "\t\n\r ", chart: null },
  { value: "\u00A0", chart: null },
  // Names, and names with whitespace around them.
  { value: "gvisor", chart: "gvisor" },
  { value: "kata-qemu", chart: "kata-qemu" },
  { value: " gvisor\t", chart: "gvisor" },
  { value: "\n kata-qemu ", chart: "kata-qemu" },
  { value: "\tgvisor\n", chart: "gvisor" },
  { value: "\r\nkata-qemu\v\f", chart: "kata-qemu" },
  { value: "\u2028gvisor", chart: "gvisor" },
  { value: "\u3000gvisor", chart: "gvisor" },
  { value: "a--b.c-d", chart: "a--b.c-d" },
  { value: "123", chart: "123" },
  { value: "5", chart: "5" },
  { value: "true", chart: "true" },
  { value: "a", chart: "a" },
  { value: `${a(63)}.b`, chart: `${a(63)}.b` },
  // Neither reads the 63-character label limit; a RuntimeClass name has none.
  { value: `${a(64)}.b`, chart: `${a(64)}.b` },
  { value: a(253), chart: a(253) },
  { value: dotted253, chart: dotted253 },
  { value: ` ${a(253)}\t`, chart: a(253) },
  // Not a Kubernetes object name: both refuse.
  { value: "Gvisor", chart: REFUSED },
  { value: "gVisor", chart: REFUSED },
  { value: "KATA-QEMU", chart: REFUSED },
  { value: "-gvisor", chart: REFUSED },
  { value: "gvisor-", chart: REFUSED },
  { value: ".gvisor", chart: REFUSED },
  { value: "gvisor.", chart: REFUSED },
  { value: "a..b", chart: REFUSED },
  { value: "a.-b", chart: REFUSED },
  { value: "a-.b", chart: REFUSED },
  { value: "g_visor", chart: REFUSED },
  // The same after a dot: a label past the first is held to the same rule.
  { value: "kata.Gvisor", chart: REFUSED },
  { value: "kata.-gvisor", chart: REFUSED },
  { value: "kata.gvisor-", chart: REFUSED },
  { value: "kata.a..b", chart: REFUSED },
  { value: "kata.g_visor", chart: REFUSED },
  { value: "g visor", chart: REFUSED },
  { value: "gvisor\nx", chart: REFUSED },
  { value: "1e+21", chart: REFUSED },
  { value: "\u200Bgvisor", chart: REFUSED },
  { value: "\u180Egvisor", chart: REFUSED },
  { value: "\uFF47visor", chart: REFUSED },
  { value: "\u212Aata", chart: REFUSED },
  // U+FEFF inside a name or right before a dot: JavaScript's trim keeps it
  // there, so the scheduler refuses it too.
  { value: "g\uFEFFvisor", chart: REFUSED },
  { value: "gvisor\uFEFF.kata", chart: REFUSED },
  { value: a(254), chart: REFUSED },
  { value: dotted254, chart: REFUSED },
  // Go's trim keeps U+FEFF and JavaScript's drops it: the chart refuses what
  // the scheduler would read as another name, so no such text reaches it.
  { value: "\uFEFF", chart: REFUSED, scheduler: null },
  { value: "\uFEFFgvisor", chart: REFUSED, scheduler: "gvisor" },
  { value: "gvisor\uFEFF", chart: REFUSED, scheduler: "gvisor" },
  { value: "kata.gvisor\uFEFF", chart: REFUSED, scheduler: "kata.gvisor" },
  // Go's trim drops U+0085 and JavaScript's keeps it: the chart renders the
  // name without it, which is all the scheduler is given.
  { value: "\u0085", chart: null, scheduler: REFUSED },
  { value: "\u0085gvisor", chart: "gvisor", scheduler: REFUSED },
];
