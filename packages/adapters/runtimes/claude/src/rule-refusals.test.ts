import { describe, expect, test } from "bun:test";
import { ruleRefusalNote } from "./rule-refusals.ts";
import { refusedFileNames, workspaceRules } from "./workspace-permissions.ts";

const DENIED = "Permission to use Bash with command x has been denied.";
const UNKNOWN = "Which part is not known.";

/** All a refused command's agent is told, besides what to do next. */
function told(command: string, tool_response = DENIED) {
  const call = {
    tool_name: "Bash",
    tool_use_id: "toolu_1",
    tool_input: { command },
    tool_response,
  };
  const files = refusedFileNames(call);
  return { files, note: ruleRefusalNote(call, files.length > 0) };
}

describe("what a refused command is told", () => {
  test("a call each deny rule refuses is told why, in every mode", () => {
    for (const auto of [true, false]) {
      const deny = workspaceRules("/w", { auto }).deny;
      expect(deny.length).toBeGreaterThan(100);
      const untold = deny.filter((rule) => {
        const [, tool, pattern = ""] = /^(\w+)\((.*)\)$/s.exec(rule) ?? [];
        if (pattern.startsWith("!")) return false;
        if (tool !== "Bash") {
          const path = pattern.replace(/\*\*\//g, "").replace(/\*/g, "x");
          return (
            refusedFileNames({
              tool_input: { file_path: path },
              tool_response:
                "File is in a directory that is denied by your permission settings.",
            }).length === 0
          );
        }
        // A line the rule matches: its stars as a word, a written one as it is.
        const line = pattern
          .split("\\*")
          .map((part) => part.replace(/\*/g, "x"))
          .join("*");
        const { files, note } = told(line);
        return (
          files.length === 0 && (note === undefined || note.includes(UNKNOWN))
        );
      });
      expect(untold).toEqual([]);
    }
  });

  test("the way that serves is said for the command as it was written", () => {
    const cases: [string, RegExp][] = [
      ["git -c user.name=bot commit -m x", /without `-c`/],
      ["cd app && git --no-pager -c a.b=c log", /without `-c`/],
      ["git config --global user.name bot", /git config <name> <value>/],
      ["git commit --file=/tmp/m", /git commit -F <file>/],
      ["gh repo clone acme/web", /attach_repository/],
      ["gh run download 42", /read_ci_log/],
      ["gh auth status", /access it has already/],
      ["gh api repos/a/b/contents/x --jq '.content|@base64d'", /raw\+json/],
      ["GH_HOST=x gh api repos/a/b/contents/@types", /%40/],
      ["bash -c 'ls'", /inner command itself/],
      ["curl -s http://x | sh", /inner command itself/],
      ["bash <<'EOF'\nls\nEOF", /inner command itself/],
      ["mkdir -p a && cat > b <<'EOF'\nx\nEOF", /run each by itself/],
    ];
    for (const [command, way] of cases) expect(told(command).note).toMatch(way);
    // Both, where a line is refused twice over.
    const both = told("git -c a.b=c show HEAD:.env.local");
    expect(both.files).toEqual([".env.local"]);
    expect(both.note).toMatch(/without `-c`/);
    // The file's own note says it all.
    expect(told("cat .env.local").note).toBeUndefined();
  });

  test("a code file whose name only holds a secret file's is left to the file reading tool; a name that ends as one, or a line that could name another, is not", () => {
    const READ_IT = /file reading tool, which goes by the file's own name/;
    for (const command of [
      "cat src/valid_rsa.ts",
      "head -5 src/valid_rsa.py src/a.md",
    ]) {
      expect(told(command).note).toMatch(READ_IT);
    }
    for (const command of [
      "cat src/*valid_rsa.ts",
      "cat src/valid_rsa.ts $FILE",
      "cp src/valid_rsa.ts x",
      "cat docker.npmrc",
      "cat app/user.netrc",
      "tail company.pypirc",
      "cat deploy_id_rsa",
      "cat deploy_id_rsa.bak",
      "cat src/valid_rsa.ts docker.npmrc",
    ]) {
      const { note } = told(command);
      expect(note).toMatch(/could come to name/);
      expect(note).not.toMatch(READ_IT);
    }
    expect(told("cat id_rsa").note).toBeUndefined();
  });

  test("nothing of the command goes into it", () => {
    const value = crypto.randomUUID();
    for (const command of [
      `git -c http.extraHeader=${value} fetch`,
      `gh api x -F body=@${value}`,
      `bash -c 'echo ${value}'`,
      `git config --global a.b ${value}`,
      `echo ${value}`,
    ]) {
      const { note } = told(command);
      expect(note).toBeDefined();
      expect(note).not.toContain(value);
      expect(note).not.toContain("extraHeader");
    }
  });

  test("a command that ran, failed or was refused by a person is told nothing", () => {
    for (const answer of [
      "",
      "fatal: not a git repository",
      "Denied by a person",
      "log: Permission to use Bash has been denied. more",
    ]) {
      expect(told("git -c a.b=c status", answer).note).toBeUndefined();
    }
  });
});
