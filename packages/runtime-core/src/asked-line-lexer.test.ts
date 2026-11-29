// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the lines are shell text, `${…}` among it
import { describe, expect, test } from "bun:test";
import { wideLex } from "./asked-line-lexer.ts";

/**
 * The lexer's table: what it reads with certainty, and what it stops at. A
 * line it stops at goes to a person, so each stop here is a form the wide
 * reading must not pass on a guess. The lines are data, never run.
 */

const words = (line: string) =>
  wideLex(line).commands.map((command) =>
    command.words.map((word) => word.text).join(" "),
  );

// [name, line, the commands it holds, each as its words joined by a blank]
const READ: [string, string, string[]][] = [
  ["plain words", "ls -la notes", ["ls -la notes"]],
  ["single quotes keep text", "echo 'a b'", ["echo a b"]],
  ["a backslash keeps a blank", "echo a\\ b", ["echo a b"]],
  ["escapes in double quotes", 'echo "a \\$b \\"c\\""', ['echo a $b "c"']],
  ["an ANSI-C quote with a named escape", "echo $'a\\tb'", ["echo a\tb"]],
  ["every separator", "a; b && c || d | e & f", ["a", "b", "c", "d", "e", "f"]],
  ["a line break", "a\nb", ["a", "b"]],
  ["a comment", "ls # x; rm", ["ls"]],
  ["a # inside a word", "echo a#b", ["echo a#b"]],
  ["a quoted #", "echo '#' x", ["echo # x"]],
  ["a group", "(ls; cat x)", ["ls", "cat x"]],
  ["a brace group", "{ ls; }", ["ls"]],
  ["a substitution is read inside", "echo $(cat x)", ["cat x", "echo $()"]],
  ["a backtick is read inside", "echo `cat x`", ["cat x", "echo $()"]],
  [
    "a process substitution",
    "diff <(ls a) <(ls b)",
    ["ls a", "ls b", "diff $() $()"],
  ],
  ["arithmetic", "echo $((1+2))", ["echo $(())"]],
  ["a parameter expansion", "echo ${x:-y}", ["echo ${x:-y}"]],
  ["redirects leave the words", "cat x > out 2>&1", ["cat x"]],
  ["a redirect before the command", "3>out ls", ["ls"]],
  ["a named descriptor", "{fd}>out ls", ["ls"]],
  ["a pipe with its stderr", "ls |& cat", ["ls", "cat"]],
  ["a pipe carries over a line break", "echo a | \n cat", ["echo a", "cat"]],
  ["a quoted heredoc body is text", "cat <<'EOF'\n$(rm x)\nEOF", ["cat"]],
  [
    "an unquoted heredoc body is read",
    "cat <<EOF\n$(rm x)\nEOF",
    ["rm x", "cat"],
  ],
  ["a here-string is text", "sh <<< 'ls'", ["sh"]],
  ["a keyword is skipped", "if ls; then cat x; fi", ["ls", "cat x"]],
  ["time and its option are skipped", "time -p ls", ["ls"]],
  ["a bracket test", "[[ -f x ]] && ls", ["[[ -f x ]]", "ls"]],
  ["a joined line between words", "ls \\\n x", ["ls x"]],
  ["a setting before the command", "X=1 ls", ["X=1 ls"]],
];

// [name, line, why it stops]
const STOPS: [string, string, string][] = [
  ["an open single quote", "echo 'a", "an open quote"],
  ["an open double quote", 'echo "a', "an open quote"],
  ["an open substitution", "echo $(ls", "a ( without its )"],
  ["an open group", "(ls", "a ( without its )"],
  ["an open parameter expansion", "echo ${x", "a ${ without its end"],
  ["an open backtick", "echo `ls", "an open backtick"],
  ["a heredoc with no end", "cat <<EOF\nx", "a heredoc without its end"],
  ["a backslash at the end", "ls \\", "a backslash at the end"],
  ["a ) with no (", "ls )", "a ) without its ("],
  ["a joined line inside a word", "l\\\ns", "a joined line inside a word"],
  ["a joined line after a $", "echo $\\\nX", "a joined line after a $"],
  [
    "a joined line inside an operator",
    "a &\\\n& b",
    "a joined line inside an operator",
  ],
  ["case", "case x in x) ls;; esac", "a case command"],
  ["a case list", "ls ;; ls", "a case list"],
  ["function", "function f { ls; }", "a function command"],
  ["select", "select x in a; do ls; done", "a select command"],
  ["coproc", "coproc ls", "a coproc command"],
  ["a (( command", "(( x = 1 ))", "a (( command"],
  ["a function definition", "f() { ls; }", "a ( inside a word"],
  ["an array", "a=(x y)", "a ( inside a word"],
  ["a localized quote", 'echo $"x"', 'a $" quote'],
  [
    "an escape bash and zsh read apart",
    "echo $'\\x{64}'",
    "an escape the line does not read",
  ],
  ["an unknown escape", "echo $'\\q'", "an escape the line does not read"],
  [
    "a command in a parameter expansion",
    "echo ${ ls; }",
    "a ${ this does not read",
  ],
  [
    "a quote in a parameter expansion",
    'echo ${x"y"}',
    "a quote in a parameter expansion",
  ],
  [
    "a substitution in arithmetic",
    "echo $(( $(x) ))",
    "a substitution in arithmetic",
  ],
  ["a quote in arithmetic", "echo $((x'y'))", "a quote in arithmetic"],
  ["a redirect with no target", "ls >", "a redirect without a target"],
  ["a redirect to a comment", "ls > #x", "a redirect without a target"],
  ["a <& that names no descriptor", "ls <& x", "a <& that names no descriptor"],
  [
    "a process substitution in a word",
    "ls x<(y)",
    "a process substitution inside a word",
  ],
  [
    "a process substitution before a word",
    "ls >(cat)x",
    "a process substitution glued to a word",
  ],
  ["a heredoc delimiter with a blank", 'cat <<"a b"', "a heredoc delimiter"],
  [
    "a heredoc end glued to a )",
    "cat <<EOF\nx\nEOF)",
    "a heredoc end glued to a )",
  ],
  [
    "a line break in a substitution while a heredoc waits",
    "cat <<EOF $(true\nx\nEOF\n)",
    "a line break inside a substitution while a heredoc waits",
  ],
  ["a control character", "ls \x01", "a control character"],
  [
    "commands nested too deep",
    `${"( ".repeat(49)}ls${" )".repeat(49)}`,
    "commands nested too deep",
  ],
];

describe("what the lexer reads with certainty", () => {
  test.each(READ)("%s", (_name, line, commands) => {
    const read = wideLex(line);
    expect(read.unsure).toBeUndefined();
    expect(words(line)).toEqual(commands);
  });
});

describe("what the lexer stops at", () => {
  test.each(STOPS)("%s", (_name, line, why) => {
    expect(wideLex(line).unsure).toContain(why);
  });
});

describe("what a command carries", () => {
  test("a quoted heredoc keeps its body as text", () => {
    const [command] = wideLex("cat <<'EOF'\n$(rm x)\nEOF").commands;
    expect(command?.heredocs).toEqual([{ body: "$(rm x)", quoted: true }]);
  });

  test("a here-string is kept apart from the words", () => {
    const [command] = wideLex("sh <<< 'ls x'").commands;
    expect(command?.strings.map((word) => word.text)).toEqual(["ls x"]);
  });

  test("a word shows an expansion it cannot spell", () => {
    const [command] = wideLex("ls $X *.ts {a,b} 'q'").commands;
    expect(
      command?.words.map((word) => [word.opaque, word.glob, word.brace]),
    ).toEqual([
      [false, false, false],
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ]);
  });

  test("a redirect keeps its target and whether it is numbered and spaced", () => {
    const [command] = wideLex("ls 2> /dev/null >out").commands;
    expect(
      command?.redirects.map((r) => [r.op, r.target?.text, r.fd, r.spaced]),
    ).toEqual([
      [">", "/dev/null", true, true],
      [">", "out", false, false],
    ]);
  });

  test("a piped command knows it is fed", () => {
    const commands = wideLex("echo a | cat").commands;
    expect(commands.map((command) => command.piped)).toEqual([false, true]);
  });

  test("&> is a redirect, or as sh reads it the end of a command", () => {
    const words = (line: string, sh: boolean) =>
      wideLex(line, 0, false, sh).commands.map((command) =>
        command.words.map((word) => word.text),
      );
    expect(words("ls &>f sudo ls", false)).toEqual([["ls", "sudo", "ls"]]);
    expect(words("ls &>f sudo ls", true)).toEqual([["ls"], ["sudo", "ls"]]);
    expect(words("echo $(ls &>>f run0 ls)", true)).toEqual([
      ["ls"],
      ["run0", "ls"],
      ["echo", "$()"],
    ]);
  });

  test("a $' ' is read where bash and zsh read it alike", () => {
    const text = (line: string) => wideLex(line).commands[0]?.words[1]?.text;
    expect(text("echo $'a\\tb\\x41\\101\\u2713'")).toBe("a\tbAA✓");
    expect(wideLex("echo $'\\cA'").unsure).toBe(
      "an escape the line does not read",
    );
  });
});
