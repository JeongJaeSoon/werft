/** A comment, a literal, a quoted name, a word, a parameter or one sign. */
const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_][\w$]*|\$\d+|\S/g;

/** What follows a table that has no alias. */
const AFTER_TABLE = new Set(
  "where set on using join inner left right full cross natural order group having limit offset for union returning when values select default do lateral as window fetch except intersect from".split(
    " ",
  ),
);

const FROM_ENDS = new Set(
  "where join left right full inner cross order for group having limit".split(
    " ",
  ),
);

type Token = { text: string; word: string; depth: number };

function tokensOf(statement: string): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  for (const [text] of statement.matchAll(TOKEN)) {
    if (text.startsWith("--") || text.startsWith("/*")) continue;
    if (text === ")") depth -= 1;
    tokens.push({ text, word: text.toLowerCase(), depth });
    if (text === "(") depth += 1;
  }
  return tokens;
}

function nameOf(token: Token | undefined): string | undefined {
  if (token === undefined || !/^["a-z_]/i.test(token.text)) return undefined;
  return token.text.startsWith('"') ? token.text.slice(1, -1) : token.word;
}

/** The table named at `at`, without its schema, and what it goes by. */
function tableAt(tokens: readonly Token[], at: number) {
  let end = tokens[at]?.word === "only" ? at + 1 : at;
  if (tokens[end + 1]?.text === ".") end += 2;
  const name = nameOf(tokens[end]);
  const named = tokens[end + 1]?.word === "as" ? end + 2 : end + 1;
  const alias = nameOf(tokens[named]);
  return {
    name,
    alias: alias === undefined || AFTER_TABLE.has(alias) ? name : alias,
  };
}

/** The tables in the FROM of the SELECT whose `FOR` lock stands at `at`. */
function selectedBefore(tokens: readonly Token[], at: number) {
  const depth = tokens[at]?.depth ?? 0;
  let from = at;
  while (from > 0 && (tokens[from]?.depth ?? 0) >= depth) {
    if (tokens[from]?.depth === depth && tokens[from]?.word === "select") break;
    from -= 1;
  }
  const tables: ReturnType<typeof tableAt>[] = [];
  let listed = false;
  for (let i = from; i < at; i += 1) {
    const token = tokens[i];
    if (token?.depth !== depth) continue;
    if (token.word === "from" || token.word === "join") {
      tables.push(tableAt(tokens, i + 1));
      listed = token.word === "from";
    } else if (listed && token.text === ",") {
      tables.push(tableAt(tokens, i + 1));
    } else if (FROM_ENDS.has(token.word)) listed = false;
  }
  return tables;
}

/**
 * The tables whose rows a statement may wait to lock: what it updates,
 * deletes, writes over on a conflict, or selects `FOR` a lock. A deeper query
 * comes before the one around it, which is how they are run. One that does
 * not wait (SKIP LOCKED, NOWAIT) is in no deadlock. The key locks of foreign
 * keys are in no statement, so they are not here.
 */
export function rowLocksOf(statement: string): string[] {
  const tokens = tokensOf(statement);
  const queries = new Set<string>();
  const locks: { table: string; depth: number }[] = [];
  const add = (at: number, table: string | undefined) => {
    if (table !== undefined) {
      locks.push({ table, depth: tokens[at]?.depth ?? 0 });
    }
  };
  let inserted: string | undefined;
  for (const [i, { word }] of tokens.entries()) {
    const before = tokens[i - 1]?.word ?? "";
    const after = tokens[i + 1]?.word ?? "";
    if (word === "as" && /^(\(|materialized|not)$/.test(after)) {
      queries.add(nameOf(tokens[i - 1]) ?? "");
    } else if (word === "insert" && after === "into") {
      inserted = tableAt(tokens, i + 2).name;
    } else if (word === "delete" && after === "from") {
      add(i, tableAt(tokens, i + 2).name);
    } else if (word === "update" && before === "do") {
      add(i, inserted);
    } else if (word === "update" && before !== "for" && before !== "key") {
      add(i, tableAt(tokens, i + 1).name);
    } else if (word === "for") {
      let end = i + 1;
      if (after === "no") end += 2;
      else if (after === "key") end += 1;
      if (!/^(update|share)$/.test(tokens[end]?.word ?? "")) continue;
      const only: (string | undefined)[] = [];
      if (tokens[end + 1]?.word === "of") {
        do {
          end += 2;
          only.push(nameOf(tokens[end]));
        } while (tokens[end + 1]?.text === ",");
      }
      if (/^(skip|nowait)$/.test(tokens[end + 1]?.word ?? "")) continue;
      for (const { name, alias } of selectedBefore(tokens, i)) {
        if (only.length === 0 || only.includes(alias)) add(i, name);
      }
    }
  }
  return locks
    .filter(({ table }) => !queries.has(table))
    .sort((a, b) => b.depth - a.depth)
    .map(({ table }) => table);
}
