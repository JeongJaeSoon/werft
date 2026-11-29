/**
 * The wide reading's lexer: a line read once as a shell reads it, into the
 * commands it holds, or the reason it cannot be read with certainty. A line
 * that stops reading goes to a person; nothing here guesses at a word's
 * boundary.
 */

export type WWord = {
  text: string;
  written: string;
  /** Holds an expansion whose value the line does not show. */
  opaque: boolean;
  /** May be no word or several: an unquoted expansion, a glob, a brace list. */
  loose: boolean;
  glob: boolean;
  brace: boolean;
};
export type WRedirect = {
  op: string;
  target?: WWord;
  write: boolean;
  read: boolean;
  fd: boolean;
  /** A blank stands between the operator and its target. */
  spaced: boolean;
};
export type WCommand = {
  words: WWord[];
  redirects: WRedirect[];
  /** Words and redirects in the order written, quotes taken off. */
  all: string[];
  heredocs: { body: string; quoted: boolean }[];
  strings: WWord[];
  piped: boolean;
};
class Unsure extends Error {}

/**
 * A word as written with its escapes, quotes, `${…}` and `$(…)` taken out, in
 * one pass: an opener with no closer stays as written.
 */
function unquotedOf(written: string): string {
  const closers = new Map<string, number>();
  const closer = (close: string, from: number) => {
    const known = closers.get(close);
    if (known !== undefined && (known === -1 || known >= from)) return known;
    const found = written.indexOf(close, from);
    closers.set(close, found);
    return found;
  };
  // A double quote that does not close leaves every later one unclosed.
  let doubleOpen = false;
  let out = "";
  let at = 0;
  while (at < written.length) {
    const c = written[at] as string;
    let end = -1;
    if (c === "\\") {
      if (at + 1 < written.length) end = at + 2;
    } else if (c === "'") {
      const close = closer("'", at + 1);
      if (close !== -1) end = close + 1;
    } else if (c === '"' && !doubleOpen) {
      let j = at + 1;
      while (j < written.length) {
        if (written[j] === "\\" && j + 1 < written.length) j += 2;
        else if (written[j] === '"' || written[j] === "\\") break;
        else j += 1;
      }
      if (written[j] === '"') end = j + 1;
      else doubleOpen = true;
    } else if (
      c === "$" &&
      (written[at + 1] === "{" || written[at + 1] === "(")
    ) {
      const close = closer(written[at + 1] === "{" ? "}" : ")", at + 2);
      if (close !== -1) end = close + 1;
    }
    if (end === -1) {
      out += c;
      at += 1;
    } else {
      at = end;
    }
  }
  return out;
}

/** A `*`, a `?`, or a `[…]` with something inside. */
function globIn(bare: string): boolean {
  if (bare.includes("*") || bare.includes("?")) return true;
  let close = -1;
  for (let at = bare.indexOf("["); at !== -1; at = bare.indexOf("[", at + 1)) {
    if (close !== -1 && close < at + 1) close = -1;
    if (close === -1) close = bare.indexOf("]", at + 1);
    if (close === -1) return false;
    if (close > at + 1) return true;
  }
  return false;
}

/** A `{…}` with no space or brace inside that holds a `,` or a `..`. */
function braceIn(bare: string): boolean {
  for (let at = bare.indexOf("{"); at !== -1; ) {
    let j = at + 1;
    let list = false;
    while (j < bare.length && !/[{}\s]/.test(bare[j] as string)) {
      if (bare[j] === "," || (bare[j] === "." && bare[j + 1] === ".")) {
        list = true;
      }
      j += 1;
    }
    if (bare[j] === "}" && list) return true;
    at = bare[j] === "{" ? j : bare.indexOf("{", j + 1);
  }
  return false;
}

const KEYWORDS_SKIPPED = [
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "while",
  "until",
  "do",
  "done",
  "!",
  "{",
  "}",
];
const KEYWORDS_UNSURE = ["case", "esac", "function", "select", "coproc"];
const ANSI_C_LETTERS: Readonly<Record<string, string>> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
};

/**
 * The text a `$'…'` gives, where bash and zsh read its escapes alike: a
 * letter, a quote, a backslash, a character by its number in octal or hex
 * (one above ASCII is kept as that character, not as bytes). Null when an
 * escape is read another way by one of them, or by neither: a control
 * character (`\cx`), `\x{…}`, a `\0` before three more digits, a number
 * that gives a NUL or more than a byte, an ASCII character by its code
 * point (a bash before 4.2 keeps that escape as written), a letter that
 * names nothing.
 */
export function ansiC(quoted: string): string | null {
  let read = true;
  const text = quoted.replace(
    /\\(?:x([\da-fA-F]{1,2})|(?!0[0-7]{3})([0-7]{1,3})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|([\s\S]))/g,
    (_, hex, octal, short, long, letter) => {
      const byte = hex !== undefined || octal !== undefined;
      const point = Number.parseInt(
        octal ?? hex ?? short ?? long ?? "",
        octal === undefined ? 16 : 8,
      );
      const given =
        letter !== undefined
          ? ANSI_C_LETTERS[letter]
          : point >= (byte ? 1 : 0x80) && point <= (byte ? 0xff : 0x10ffff)
            ? String.fromCodePoint(point)
            : undefined;
      read &&= given !== undefined;
      return given ?? "";
    },
  );
  return read ? text : null;
}

export type Lexed = { commands: WCommand[]; unsure?: string };
/**
 * `shAmpersand` reads `&>` as sh does: the `&` ends the command and the
 * `>` starts a redirect of the next one. bash and zsh read a redirect there.
 */
export function wideLex(
  src: string,
  level = 0,
  body = false,
  shAmpersand = false,
): Lexed {
  const out: WCommand[] = [];
  let i = 0;
  const pending: {
    delimiter: string;
    quoted: boolean;
    dash: boolean;
    into: WCommand;
  }[] = [];
  const unsure = (why: string): never => {
    throw new Unsure(why);
  };
  if (level > 8)
    return { commands: [], unsure: "substitutions nested too deep" };
  let nesting = 0;
  type State = { text: string; opaque: boolean; loose: boolean };

  const blanks = () => {
    for (;;) {
      if (src[i] === " " || src[i] === "\t") i += 1;
      else if (src[i] === "\\" && src[i + 1] === "\n") i += 2;
      else break;
    }
  };

  function bodies(): void {
    while (pending.length > 0) {
      const h = pending.shift() as (typeof pending)[number];
      const lines: string[] = [];
      let found = false;
      while (i < src.length) {
        let e = src.indexOf("\n", i);
        if (e === -1) e = src.length;
        const line = src.slice(i, e);
        const cmp = h.dash ? line.replace(/^\t+/, "") : line;
        i = Math.min(e + 1, src.length);
        if (cmp === h.delimiter) {
          found = true;
          break;
        }
        if (cmp.startsWith(`${h.delimiter})`))
          unsure("a heredoc end glued to a )");
        if (!h.quoted && line.endsWith("\\"))
          unsure("a joined line in a heredoc");
        lines.push(line);
      }
      if (!found) unsure("a heredoc without its end");
      const body = lines.join("\n");
      if (!h.quoted) {
        const sub = wideLex(body, level + 1, true, shAmpersand);
        out.push(...sub.commands);
        if (sub.unsure !== undefined) unsure(sub.unsure);
      }
      h.into.heredocs.push({ body, quoted: h.quoted });
    }
  }

  function dollar(st: State, inQuote: boolean): void {
    const n = src[i + 1];
    if (n === "\\" && src[i + 2] === "\n") unsure("a joined line after a $");
    if (n === "(") {
      if (src[i + 2] === "(") {
        let depth = 0;
        let j = i + 3;
        for (; j < src.length; j += 1) {
          const c = src[j] as string;
          if (c === "(") depth += 1;
          else if (c === ")") {
            if (depth === 0) break;
            depth -= 1;
          } else if (c === "$" && src[j + 1] === "(")
            unsure("a substitution in arithmetic");
          else if ("'\"\\`\n".includes(c)) unsure("a quote in arithmetic");
        }
        if (src[j] !== ")" || src[j + 1] !== ")")
          unsure("arithmetic without its end");
        st.text += "$(())";
        st.opaque = true;
        i = j + 2;
        return;
      }
      i += 2;
      list(")");
      st.text += "$()";
      st.opaque = true;
      if (!inQuote) st.loose = true;
      return;
    }
    if (n === "{") {
      if (!/[A-Za-z_0-9!#@*?$-]/.test(src[i + 2] ?? ""))
        unsure("a ${ this does not read");
      const from = i;
      let depth = 1;
      i += 2;
      while (depth > 0) {
        if (i >= src.length) unsure("a ${ without its end");
        const c = src[i] as string;
        if (c === "$" && src[i + 1] === "(") {
          if (src[i + 2] === "(") unsure("arithmetic in a parameter expansion");
          i += 2;
          list(")");
          continue;
        }
        if (c === "$" && src[i + 1] === "{") {
          depth += 1;
          i += 2;
          continue;
        }
        if (c === "}") depth -= 1;
        else if ("'\"\\`\n".includes(c))
          unsure("a quote in a parameter expansion");
        i += 1;
      }
      st.text += src.slice(from, i);
      st.opaque = true;
      if (!inQuote) st.loose = true;
      return;
    }
    if (n === "'" && !inQuote) {
      // The quote ends at the first `'` no backslash escapes.
      let j = i + 2;
      for (; j < src.length && src[j] !== "'"; j += 1)
        if (src[j] === "\\") j += 1;
      if (j >= src.length) unsure("an open quote");
      const text = ansiC(src.slice(i + 2, j));
      if (text === null) unsure("an escape the line does not read");
      st.text += text as string;
      i = j + 1;
      return;
    }
    if (n === '"' && !inQuote) unsure('a $" quote');
    if (n !== undefined && /[A-Za-z_]/.test(n)) {
      let j = i + 1;
      while (j < src.length && /\w/.test(src[j] as string)) j += 1;
      st.text += src.slice(i, j);
      i = j;
      st.opaque = true;
      if (!inQuote) st.loose = true;
      return;
    }
    if (n !== undefined && /[0-9@*#?$!_-]/.test(n)) {
      st.text += `$${n}`;
      i += 2;
      st.opaque = true;
      if (!inQuote) st.loose = true;
      return;
    }
    st.text += "$";
    i += 1;
  }

  function backtick(st: State, inQuote: boolean): void {
    let j = i + 1;
    for (; j < src.length && src[j] !== "`"; j += 1)
      if (src[j] === "\\") j += 1;
    if (j >= src.length) unsure("an open backtick");
    const body = src
      .slice(i + 1, j)
      .replace(inQuote ? /\\([\\`$"])/g : /\\([\\`$])/g, "$1");
    if (body.includes("`")) unsure("backticks inside backticks");
    if (body.includes("\n") && pending.length > 0)
      unsure("a line break inside a substitution while a heredoc waits");
    const sub = wideLex(body, level + 1, false, shAmpersand);
    out.push(...sub.commands);
    if (sub.unsure !== undefined) unsure(sub.unsure);
    i = j + 1;
    st.text += "$()";
    st.opaque = true;
    if (!inQuote) st.loose = true;
  }

  function word(test = false): WWord {
    const from = i;
    const st: State = { text: "", opaque: false, loose: false };
    while (i < src.length) {
      const c = src[i] as string;
      if (c === " " || c === "\t" || c === "\n") break;
      if (c === ";") break;
      if (!test && "&|<>)".includes(c)) break;
      if (!test && c === "(") unsure("a ( inside a word");
      if (c === "\\") {
        if (i + 1 >= src.length) unsure("a backslash at the end");
        if (src[i + 1] === "\n") {
          const after = src[i + 2] ?? "\n";
          const fdLike = /^(\d+|\{[A-Za-z_]\w*\})$/.test(src.slice(from, i));
          if (
            !" \t\n;&|<>)".includes(after) ||
            ((after === "<" || after === ">") && fdLike)
          )
            unsure("a joined line inside a word");
          break;
        }
        st.text += src[i + 1];
        i += 2;
        continue;
      }
      if (c === "'") {
        const close = src.indexOf("'", i + 1);
        if (close === -1) unsure("an open quote");
        st.text += src.slice(i + 1, close);
        i = close + 1;
        continue;
      }
      if (c === '"') {
        i += 1;
        for (;;) {
          if (i >= src.length) unsure("an open quote");
          const q = src[i] as string;
          if (q === '"') {
            i += 1;
            break;
          }
          if (q === "\\") {
            const n = src[i + 1];
            if (n === undefined) unsure("an open quote");
            if (n === "\n") i += 2;
            else if ('$`"\\'.includes(n as string)) {
              st.text += n;
              i += 2;
            } else {
              st.text += "\\";
              i += 1;
            }
            continue;
          }
          if (q === "$") {
            dollar(st, true);
            continue;
          }
          if (q === "`") {
            backtick(st, true);
            continue;
          }
          st.text += q;
          i += 1;
        }
        continue;
      }
      if (c === "$") {
        dollar(st, false);
        continue;
      }
      if (c === "`") {
        backtick(st, false);
        continue;
      }
      if (c < " " || c === "\x7f") unsure("a control character");
      st.text += c;
      i += 1;
    }
    const written = src.slice(from, i);
    const bare = unquotedOf(written);
    const glob = globIn(bare);
    const brace = braceIn(bare);
    return {
      text: st.text,
      written,
      opaque: st.opaque,
      loose: st.loose || glob || brace,
      glob,
      brace,
    };
  }

  function redirect(cmd: WCommand, fd = false): void {
    const ops =
      src[i] === "&"
        ? ["&>>", "&>"]
        : src[i] === ">"
          ? [">>", ">&", ">|", ">"]
          : ["<<<", "<<-", "<<", "<&", "<>", "<"];
    const op = ops.find((o) => src.startsWith(o, i)) as string;
    i += op.length;
    const gap = i;
    blanks();
    const spaced = i > gap;
    if (op === "<<" || op === "<<-") {
      const from = i;
      while (i < src.length && !" \t\n;&|<>()".includes(src[i] as string))
        i += src[i] === "\\" ? 2 : 1;
      const raw = src.slice(from, i);
      const delimiter = raw.replace(/['"\\]/g, "");
      if (
        delimiter === "" ||
        !/^(?:[\w.-]+|'[^'\n]*'|"[^"\n$`\\]*"|\\[\w.-]+)$/.test(raw)
      )
        unsure("a heredoc delimiter");
      pending.push({
        delimiter,
        quoted: /['"\\]/.test(raw),
        dash: op === "<<-",
        into: cmd,
      });
      cmd.all.push(op + raw);
      return;
    }
    let target: WWord;
    if ((src[i] === "<" || src[i] === ">") && src[i + 1] === "(") {
      const from = i;
      i += 2;
      list(")");
      target = {
        text: "$()",
        written: src.slice(from, i),
        opaque: true,
        loose: false,
        glob: false,
        brace: false,
      };
      if (i < src.length && !" \t\n;&|<>)".includes(src[i] as string))
        unsure("a process substitution glued to a word");
    } else {
      if (i >= src.length || "\n;&|<>()#".includes(src[i] as string))
        unsure("a redirect without a target");
      target = word();
    }
    if (op === ">&" || op === "<&") {
      if (/^(\d+-?|-)$/.test(target.written)) return;
      if (op === "<&") unsure("a <& that names no descriptor");
    }
    if (op === "<<<") {
      cmd.strings.push(target);
      return;
    }
    const numbered = fd || op.startsWith("&");
    // A `2>/dev/null` is not shown to the ask rules, nor is `&> /dev/null`;
    // a spaced `2> /dev/null` is, as the split reading shows it.
    const hidden =
      target.text === "/dev/null" &&
      (numbered || op === "<") &&
      (op.startsWith("&") || !spaced);
    if (!hidden)
      cmd.all.push(
        op.includes(">>") ? ">>" : op.includes(">") ? ">" : "<",
        target.text,
      );
    cmd.redirects.push({
      op,
      target,
      write: op !== "<",
      read: op === "<" || op === "<>",
      fd: numbered,
      spaced,
    });
  }

  function list(close: ")" | undefined, fedByPipe = false): void {
    const pendingAtEntry = pending.length;
    let cont = false;
    nesting += 1;
    if (nesting > 48) unsure("commands nested too deep");
    const fresh = (): WCommand => ({
      words: [],
      redirects: [],
      all: [],
      heredocs: [],
      strings: [],
      piped: false,
    });
    let cmd = fresh();
    let timed = 0;
    let piped = fedByPipe;
    const end = (pipe = false) => {
      cont = false;
      if (
        cmd.words.length > 0 ||
        cmd.redirects.length > 0 ||
        cmd.strings.length > 0 ||
        cmd.heredocs.length > 0 ||
        cmd.all.length > 0
      ) {
        cmd.piped = piped;
        out.push(cmd);
      }
      cmd = fresh();
      timed = 0;
      piped = pipe;
    };
    for (;;) {
      blanks();
      if (i >= src.length) {
        if (close !== undefined) unsure("a ( without its )");
        if (pending.length > 0) unsure("a heredoc without its body");
        end();
        break;
      }
      const c = src[i] as string;
      if (
        "&|<>;".includes(c) &&
        ((src[i + 1] === "\\" && src[i + 2] === "\n") ||
          (src[i + 2] === "\\" &&
            src[i + 3] === "\n" &&
            "&|<>".includes(src[i + 1] ?? "")))
      )
        unsure("a joined line inside an operator");
      if (c === "\n") {
        if (close !== undefined && pendingAtEntry > 0)
          unsure("a line break inside a substitution while a heredoc waits");
        i += 1;
        bodies();
        if (
          cont &&
          cmd.all.length === 0 &&
          cmd.words.length === 0 &&
          cmd.redirects.length === 0
        )
          continue;
        end();
        continue;
      }
      if (c === "#") {
        while (i < src.length && src[i] !== "\n") i += 1;
        continue;
      }
      if (c === ";") {
        if (src[i + 1] === ";" || src[i + 1] === "&") unsure("a case list");
        i += 1;
        end();
        continue;
      }
      if (c === "&") {
        if (src[i + 1] === ">" && !shAmpersand) {
          redirect(cmd);
          continue;
        }
        const and = src[i + 1] === "&";
        i += and ? 2 : 1;
        end();
        cont = and;
        continue;
      }
      if (c === "|") {
        const two = src[i + 1] === "|";
        i += two || src[i + 1] === "&" ? 2 : 1;
        end(!two);
        cont = true;
        continue;
      }
      if (c === "(") {
        if (cmd.words.length > 0) unsure("a ( after a word");
        if (src[i + 1] === "(") unsure("a (( command");
        i += 1;
        list(")", piped);
        continue;
      }
      if (c === ")") {
        if (close === undefined) unsure("a ) without its (");
        i += 1;
        end();
        break;
      }
      if ((c === "<" || c === ">") && src[i + 1] === "(") {
        const from = i;
        i += 2;
        list(")");
        const w = {
          text: "$()",
          written: src.slice(from, i),
          opaque: true,
          loose: false,
          glob: false,
          brace: false,
        };
        if (i < src.length && !" \t\n;&|<>)".includes(src[i] as string))
          unsure("a process substitution glued to a word");
        cmd.words.push(w);
        cmd.all.push(w.text);
        continue;
      }
      if (c === "<" || c === ">") {
        redirect(cmd);
        continue;
      }
      const w = word();
      if (
        (src[i] === "<" || src[i] === ">") &&
        src[i + 1] !== "(" &&
        (/^\d+$/.test(w.written) || /^\{[A-Za-z_]\w*\}$/.test(w.written))
      ) {
        redirect(cmd, true);
        continue;
      }
      if ((src[i] === "<" || src[i] === ">") && src[i + 1] === "(")
        unsure("a process substitution inside a word");
      if (cmd.words.length === 0) {
        if (KEYWORDS_SKIPPED.includes(w.written)) continue;
        if (w.written === "time") {
          timed = 1;
          continue;
        }
        if (timed === 1 && w.written === "-p") continue;
        if (timed > 0 && w.written === "--") {
          timed = 0;
          continue;
        }
        if (KEYWORDS_UNSURE.includes(w.written))
          unsure(`a ${w.written} command`);
        if (w.written === "[[") {
          cmd.words.push(w);
          cmd.all.push(w.text);
          for (;;) {
            blanks();
            if (i >= src.length || src[i] === "\n" || src[i] === ";")
              unsure("a [[ without its ]]");
            const t = word(true);
            cmd.words.push(t);
            cmd.all.push(t.text);
            if (t.written === "]]") break;
          }
          continue;
        }
      }
      timed = 0;
      cmd.words.push(w);
      cmd.all.push(w.text);
    }
    nesting -= 1;
  }

  try {
    if (body) {
      const st: State = { text: "", opaque: false, loose: false };
      while (i < src.length) {
        const c = src[i] as string;
        if (c === "\\") i += 2;
        else if (c === "$") dollar(st, true);
        else if (c === "`") backtick(st, true);
        else i += 1;
      }
    } else {
      list(undefined);
    }
    return { commands: out };
  } catch (error) {
    if (error instanceof Unsure)
      return { commands: out, unsure: error.message };
    throw error;
  }
}
