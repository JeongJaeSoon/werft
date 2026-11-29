import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedLineRefusal, keptForPerson } from "./asked-line.ts";
import {
  ALLOWED_LESS,
  BASES,
  KNOWN_PAIR_VIOLATIONS,
  LINES,
  MORE_BLOCKED,
  PAIRS,
  type Verdict,
} from "./asked-line-forms.fixtures.ts";
import { KNOWN_VARIANT_VIOLATIONS } from "./asked-line-forms.violations.ts";

/**
 * Fixes what the wide reading of a line may and may not do, by examples: a
 * form put on a line never lets it through where the plain line goes to a
 * person. The lines are data, read by the two reading functions as strings
 * and never run by a shell.
 */

/** A throwaway workspace the verdicts are read against: notes, a sibling outside through a link, git refs, a submodule and a worktree. */
function makeWorkspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forms-")));
  const workspace = join(root, "workspace");
  const dir = (...p: string[]) =>
    mkdirSync(join(workspace, ...p), { recursive: true });
  const file = (text: string, ...p: string[]) =>
    writeFileSync(join(workspace, ...p), text);
  const sha = "0123456789abcdef0123456789abcdef01234567";
  for (const d of [
    "notes",
    "packages/x",
    "packages/runtime-core/src",
    "apps/web/src",
    "src",
    "scripts",
    "release/v1.2",
    "feature",
    "v9",
    "hot",
    "sub/hotfix/v2",
    "wt/topic",
    ".claude",
    ".git/hooks",
    ".git/refs/heads/release",
    ".git/refs/tags",
    ".git/refs/remotes/upstream",
    ".git/modules/sub/refs/heads/hotfix",
    ".git/worktrees/wt",
  ]) {
    dir(d);
  }
  mkdirSync(join(root, "outside"));
  file("ref: refs/heads/main\n", ".git", "HEAD");
  file("[core]\n", ".git", "config");
  file(`${sha}\n`, ".git", "refs", "heads", "main");
  file(`${sha}\n`, ".git", "refs", "heads", "release", "v1.2");
  file(`${sha}\n`, ".git", "refs", "heads", "topic");
  file(`${sha}\n`, ".git", "refs", "tags", "v9");
  file(`${sha}\n`, ".git", "refs", "remotes", "upstream", "hot");
  file(
    `# pack-refs with: peeled fully-peeled sorted\n${sha} refs/remotes/origin/feature\n^${sha}\n`,
    ".git",
    "packed-refs",
  );
  file("gitdir: ../.git/modules/sub\n", "sub", ".git");
  file(`${sha}\n`, ".git", "modules", "sub", "refs", "heads", "hotfix", "v2");
  file(`gitdir: ${join(workspace, ".git", "worktrees", "wt")}\n`, "wt", ".git");
  file("../..\n", ".git", "worktrees", "wt", "commondir");
  file("sample\n", "notes", "sample.txt");
  file("x\n", "notes", "p.patch");
  file("x\n", "notes", "x.txt");
  file("x\n", "packages", "a.ts");
  file("x\n", "README.md");
  file("{}\n", "package.json");
  file("{}\n", ".claude", "settings.json");
  file("{}\n", ".mcp.json");
  file("FAKE=1\n", ".env");
  file("FAKE=1\n", "apps", "web", ".env");
  symlinkSync(join(root, "outside"), join(workspace, "link"));
  return { root, workspace };
}

const made = makeWorkspace();
afterAll(() => rmSync(made.root, { recursive: true, force: true }));

const place = (shell: string | null = null) => ({
  workspace: made.workspace,
  shell: shell === null ? made.workspace : join(made.workspace, shell),
});
const verdict = (reason: string | null): Verdict =>
  reason === null ? "p" : "k";
const wide = (line: string, shell: string | null = null): Verdict =>
  verdict(keptForPerson(line, place(shell)));
const narrow = (line: string, shell: string | null = null): Verdict =>
  verdict(askedLineRefusal(line, place(shell)));

describe("the regression lines", () => {
  // The absolute verdicts of the lines the earlier reviews worked from. A
  // verdict that changes either way fails here: only a change that means to
  // change a verdict edits the fixture.
  test.each(LINES)(
    "%s %s: %s",
    (_set, _group, line, shell, expectNarrow, expectWide) => {
      expect([narrow(line, shell), wide(line, shell)]).toEqual([
        expectNarrow,
        expectWide,
      ]);
    },
  );

  test("the lines of the fixture are distinct", () => {
    const keys = LINES.map(([, , line, shell]) => `${shell ?? ""}\x00${line}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("the plain line against the line with a form", () => {
  // [line, plain line]: the line goes to a person wherever the plain one does.
  // The pairs that do not are listed as known violations until the reading is
  // replaced; the list is checked both ways.
  for (const [name, pairs] of Object.entries(PAIRS)) {
    test(`${name}: no line is read as less than its plain line`, () => {
      const found = pairs
        .filter(([line, plain]) => wide(plain) === "k" && wide(line) === "p")
        .map(([line]) => line)
        .filter((line) => !ALLOWED_LESS.includes(line))
        .sort();
      expect(found).toEqual((KNOWN_PAIR_VIOLATIONS[name] ?? []).slice().sort());
    });

    test(`${name}: the narrow reading is not looser`, () => {
      const looser = pairs.filter(
        ([line, plain]) => narrow(plain) === "k" && narrow(line) === "p",
      );
      expect(looser).toEqual([]);
    });
  }

  // Less blocked, and right to be: what the command is given is not read as
  // the plain line shows it (`flock` takes a lock file first).
  test.each(ALLOWED_LESS)("%s is allowed to pass", (line) => {
    expect(wide(line)).toBe("p");
  });
});

describe("the lines that go to a person more than their plain line", () => {
  // Text read as a command, or a form read as the spaced one on purpose, so a
  // line goes to a person that need not. A known cost, kept as rows so a
  // change in either direction shows.
  test.each(MORE_BLOCKED)("%s", (line, plain) => {
    expect([wide(line), wide(plain)]).toEqual(["k", "p"]);
  });
});

describe("the plain lines the forms are put on", () => {
  test("they keep their verdicts", () => {
    expect(BASES.map(([base]) => [base, wide(base)])).toEqual(BASES);
  });
});

type Form = {
  name: string;
  /** The line with the form put on it, or null where the form does not mean the same on this line. */
  on: (line: string) => string | null;
};

const PLAIN = /^[a-z][\w.-]*$/;
/** First words a wrapper, a prefix or a quote changes the meaning of. */
const SHELL_ONLY = [
  "cd",
  "pushd",
  "popd",
  "export",
  "unset",
  "set",
  "exit",
  "source",
  "alias",
  "read",
  "wait",
  "shift",
  "eval",
  "exec",
  "builtin",
  "command",
  "time",
  "env",
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "while",
  "until",
  "do",
  "done",
  "case",
  "esac",
  "function",
  "select",
  "coproc",
  "type",
  "which",
  "true",
  "false",
];
const words = (line: string) => line.trim().split(/\s+/);
const first = (line: string) => words(line)[0] ?? "";
const plainFirst = (line: string) =>
  PLAIN.test(first(line)) && !SHELL_ONLY.includes(first(line));
const onFirst = (line: string, to: (name: string, rest: string) => string) => {
  const [name = "", ...rest] = words(line);
  return to(name, rest.join(" "));
};
const noQuoting = (line: string) => !/['"`$\\]/.test(line);
const isSimple = (line: string) => !/[;&|<>()`{}#]/.test(line);

const prefix = (
  name: string,
  text: string,
  where: (line: string) => boolean = () => true,
): Form => ({
  name,
  on: (line) => (where(line) ? `${text}${line}` : null),
});
const suffix = (
  name: string,
  text: string,
  where: (line: string) => boolean = () => true,
): Form => ({
  name,
  on: (line) => (where(line) ? `${line}${text}` : null),
});
const glued = (name: string, op: string): Form => ({
  name,
  on: (line) =>
    plainFirst(line) || first(line) === "cd"
      ? onFirst(line, (n, rest) => `${n}${op}${rest === "" ? "" : ` ${rest}`}`)
      : null,
});
const wrapper = (name: string, text: string): Form =>
  prefix(name, text, (line) => plainFirst(line) && !/^\w+=/.test(line));
const named = (name: string, to: (name: string) => string): Form => ({
  name,
  on: (line) =>
    plainFirst(line) && first(line).length > 1
      ? onFirst(line, (n, rest) => `${to(n)}${rest === "" ? "" : ` ${rest}`}`)
      : null,
});

const FORMS: Form[] = [
  // A redirect glued to the name, before the line, after the name, after the line.
  glued("name>/dev/null", ">/dev/null"),
  glued("name&>/dev/null", "&>/dev/null"),
  glued("name</dev/null", "</dev/null"),
  glued("name>>file", ">>notes/o.txt"),
  {
    name: "name 2>/dev/null",
    on: (line) =>
      plainFirst(line)
        ? onFirst(line, (n, rest) => `${n} 2>/dev/null ${rest}`.trim())
        : null,
  },
  prefix("2>/dev/null line", "2>/dev/null ", plainFirst),
  prefix("{fd}>/dev/null line", "{fd}>/dev/null ", plainFirst),
  suffix("line 2>&1", " 2>&1", isSimple),
  // Joined to another command.
  suffix("line | head", " | head", isSimple),
  suffix("line | cat", " | cat", isSimple),
  suffix("line || true", " || true", isSimple),
  suffix("line && true", " && true", isSimple),
  suffix("line; true", "; true", isSimple),
  prefix("true && line", "true && ", isSimple),
  prefix("true; line", "true; ", isSimple),
  // Grouped.
  { name: "( line )", on: (line) => (isSimple(line) ? `( ${line} )` : null) },
  { name: "{ line; }", on: (line) => (isSimple(line) ? `{ ${line}; }` : null) },
  {
    name: "if line; then :; fi",
    on: (line) => (isSimple(line) ? `if ${line}; then :; fi` : null),
  },
  prefix("! line", "! ", (line) => isSimple(line) && plainFirst(line)),
  prefix("time line", "time ", (line) => isSimple(line) && plainFirst(line)),
  // A setting before, a comment after.
  prefix("X=1 line", "X=1 ", (line) => isSimple(line) && plainFirst(line)),
  suffix("line # note", " # note", (line) => !/[#'"\\]/.test(line)),
  // A wrapper before the command.
  wrapper("env", "env "),
  wrapper("nice", "nice "),
  wrapper("nohup", "nohup "),
  wrapper("command", "command "),
  wrapper("timeout 5", "timeout 5 "),
  wrapper("stdbuf -oL", "stdbuf -oL "),
  wrapper("setsid", "setsid "),
  wrapper("ionice -c3", "ionice -c3 "),
  // The name written another way.
  named("'name'", (n) => `'${n}'`),
  named('"name"', (n) => `"${n}"`),
  named("\\name", (n) => `\\${n}`),
  named("$'name'", (n) => `$'${n}'`),
  named("n''ame", (n) => `${n.slice(0, 1)}''${n.slice(1)}`),
  {
    name: "name \\⏎ rest",
    on: (line) =>
      plainFirst(line) && words(line).length > 1
        ? onFirst(line, (n, rest) => `${n} \\\n${rest}`)
        : null,
  },
  named("na\\⏎me", (n) => `${n.slice(0, 1)}\\\n${n.slice(1)}`),
  // Run inside something else.
  {
    name: 'echo "$(line)"',
    on: (line) => (noQuoting(line) ? `echo "$(${line})"` : null),
  },
  {
    name: "echo `line`",
    on: (line) => (noQuoting(line) ? `echo \`${line}\`` : null),
  },
  {
    name: "X=$(line); echo $X",
    on: (line) =>
      noQuoting(line) && isSimple(line) ? `X=$(${line}); echo $X` : null,
  },
  {
    name: "sh -c 'line'",
    on: (line) => (noQuoting(line) ? `sh -c '${line}'` : null),
  },
  {
    name: 'bash -c "line"',
    on: (line) => (noQuoting(line) ? `bash -c "${line}"` : null),
  },
  {
    name: "eval 'line'",
    on: (line) => (noQuoting(line) ? `eval '${line}'` : null),
  },
  {
    name: "bash <<'EOF' line",
    on: (line) => (noQuoting(line) ? `bash <<'EOF'\n${line}\nEOF` : null),
  },
  {
    name: "bash -s <<EOF line",
    on: (line) => (noQuoting(line) ? `bash -s <<EOF\n${line}\nEOF` : null),
  },
  {
    name: "sh <<< 'line'",
    on: (line) => (noQuoting(line) ? `sh <<< '${line}'` : null),
  },
  {
    name: "echo 'line' | sh",
    on: (line) => (noQuoting(line) ? `echo '${line}' | sh` : null),
  },
  // A here-string after the name, a quoted target with a blank, a command
  // substitution in the body of an unquoted heredoc.
  glued("name<<<x", "<<<x"),
  {
    name: 'name >"a b"',
    on: (line) =>
      plainFirst(line)
        ? onFirst(line, (n, rest) => `${n} >"a b" ${rest}`.trim())
        : null,
  },
  {
    name: "cat <<EOF $(line) EOF",
    on: (line) =>
      noQuoting(line) && isSimple(line) ? `cat <<EOF\n$(${line})\nEOF` : null,
  },
];

/** Forms that run the line in a child shell or a pipeline: a `cd` there does not move the shell the line was typed in. */
const CHILD = new Set([
  "line | head",
  "line | cat",
  "( line )",
  'echo "$(line)"',
  "echo `line`",
  "X=$(line); echo $X",
  "sh -c 'line'",
  'bash -c "line"',
  "bash <<'EOF' line",
  "bash -s <<EOF line",
  "sh <<< 'line'",
  "echo 'line' | sh",
  "cat <<EOF $(line) EOF",
]);
/** Forms that change what a shell reads on its standard input. */
const STDIN = new Set([
  "name</dev/null",
  "name<<<x",
  "bash <<'EOF' line",
  "bash -s <<EOF line",
  "sh <<< 'line'",
  "echo 'line' | sh",
]);
const MOVERS = ["cd", "pushd", "popd"];
const SHELLS = ["sh", "bash", "zsh", "dash", "ksh"];

/** The line with the form put on it, or null where it would not mean the same. */
const applied = (form: Form, base: string): string | null => {
  if (CHILD.has(form.name) && MOVERS.includes(first(base))) return null;
  if (STDIN.has(form.name) && SHELLS.includes(first(base))) return null;
  const line = form.on(base);
  return line === base ? null : line;
};

describe("a form put on a line", () => {
  test("there are 50 forms", () => {
    expect(FORMS).toHaveLength(50);
    expect(new Set(FORMS.map((form) => form.name)).size).toBe(50);
  });

  test("it never reads as less than the plain line, but for the known violations", () => {
    const found: string[] = [];
    const times = new Map<string, number>();
    for (const form of FORMS) {
      for (const [base, verdictOfBase] of BASES) {
        if (verdictOfBase !== "k") continue;
        const line = applied(form, base);
        if (line === null) continue;
        times.set(form.name, (times.get(form.name) ?? 0) + 1);
        if (wide(line) === "p") found.push(`${form.name}\t${base}`);
      }
    }
    // A form that never meets a line that goes to a person tests nothing.
    expect(
      FORMS.filter((form) => (times.get(form.name) ?? 0) < 20).map(
        (form) => form.name,
      ),
    ).toEqual([]);
    expect(found.sort()).toEqual([...KNOWN_VARIANT_VIOLATIONS].sort());
  }, 180_000);

  test("the narrow reading is never looser", () => {
    const looser: string[] = [];
    for (const form of FORMS) {
      for (const [base] of BASES) {
        const line = applied(form, base);
        if (line === null) continue;
        if (narrow(base) === "k" && narrow(line) === "p")
          looser.push(`${form.name}\t${base}`);
      }
    }
    expect(looser).toEqual([]);
  }, 180_000);
});
