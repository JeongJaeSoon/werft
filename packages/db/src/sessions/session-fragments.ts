import { SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

declare const fragmentKind: unique symbol;

/**
 * A piece of SQL another domain hands a sessions command, of one kind of a
 * closed list. A kind is never taken for another: each has its own type,
 * made by its function below, which freezes the text so it cannot grow
 * after it is made.
 */
type Fragment<Kind extends string> = SQL & {
  readonly [fragmentKind]: Kind;
};

/** A test of the statement's rows, true or false. */
export type Condition = Fragment<"condition">;
/** A JOIN clause: the tables a statement reads beside its own. */
export type Join = Fragment<"join">;
/** The select list a statement returns. */
export type Columns = Fragment<"columns">;
/** An ORDER BY clause, with its LIMIT if any. */
export type Order = Fragment<"order">;
/** A column or value a fragment of this domain compares with: no clause. */
export type Expression = Fragment<"expression">;

/** The alias a fragment knows a sessions row by, of those listed here. */
export type SessionAlias = Fragment<"session alias">;
/** A source set column of a turns row a fragment tests, of those listed here. */
export type SourcesColumn = Fragment<"sources column">;

// An append to the text, or to SQL nested in it, throws from here on.
function frozen(text: SQL): SQL {
  if (!Object.isFrozen(text.queryChunks)) {
    Object.freeze(text.queryChunks);
    for (const chunk of text.queryChunks)
      if (chunk instanceof SQL) frozen(chunk);
  }
  return text;
}

export const condition = (text: SQL) => frozen(text) as Condition;
export const joinOn = (text: SQL) => frozen(text) as Join;
export const columns = (text: SQL) => frozen(text) as Columns;
export const orderBy = (text: SQL) => frozen(text) as Order;
export const expression = (text: SQL) => frozen(text) as Expression;

// Each name gives a new text, so no caller holds one another caller uses.
const sessionAliases = {
  s: () => sql.raw("s"),
  sessions: () => sql.raw("sessions"),
};
export const sessionAlias = (name: keyof typeof sessionAliases) =>
  frozen(sessionAliases[name]()) as SessionAlias;
const sourcesColumns = {
  "turns.sources": () => sql.raw("turns.sources"),
  "st.sources": () => sql.raw("st.sources"),
};
export const sourcesColumn = (name: keyof typeof sourcesColumns) =>
  frozen(sourcesColumns[name]()) as SourcesColumn;

export type SqlPiece = {
  kind: "code" | "identifier" | "literal" | "comment";
  text: string;
};

/**
 * SQL text cut where PostgreSQL reads a comment (block comments nest), a
 * quoted literal (E'' strings take backslash escapes, dollar quotes their
 * tag), a quoted identifier, and the code between them. An unclosed one
 * runs to the end.
 */
export function sqlPieces(text: string): SqlPiece[] {
  const pieces: SqlPiece[] = [];
  const push = (kind: SqlPiece["kind"], from: number, to: number) => {
    if (to > from) pieces.push({ kind, text: text.slice(from, to) });
  };
  // The end of a quote opened at `from`, its quote character doubled inside.
  const closing = (from: number, quote: string, escapes: boolean) => {
    for (let at = from; at < text.length; at++) {
      if (escapes && text[at] === "\\") at++;
      else if (text[at] === quote) {
        if (text[at + 1] !== quote) return at + 1;
        at++;
      }
    }
    return text.length;
  };
  let code = 0;
  let at = 0;
  while (at < text.length) {
    const afterWord = at > 0 && /[\w$]/.test(text[at - 1] ?? "");
    let kind: SqlPiece["kind"] | undefined;
    let end = text.length;
    if (text.startsWith("--", at)) {
      kind = "comment";
      const line = text.indexOf("\n", at);
      if (line >= 0) end = line;
    } else if (text.startsWith("/*", at)) {
      kind = "comment";
      let depth = 0;
      for (let next = at; next < text.length; next++)
        if (text.startsWith("/*", next)) {
          depth++;
          next++;
        } else if (text.startsWith("*/", next)) {
          depth--;
          next++;
          if (depth === 0) {
            end = next + 1;
            break;
          }
        }
    } else if (text[at] === "'") {
      kind = "literal";
      end = closing(at + 1, "'", false);
    } else if (
      !afterWord &&
      /[eE]/.test(text[at] ?? "") &&
      text[at + 1] === "'"
    ) {
      kind = "literal";
      end = closing(at + 2, "'", true);
    } else if (text[at] === '"') {
      kind = "identifier";
      end = closing(at + 1, '"', false);
    } else if (text[at] === "$" && !afterWord) {
      const tag = /^\$(?:[A-Za-z_\u0080-￿][\w\u0080-￿]*)?\$/.exec(
        text.slice(at),
      )?.[0];
      if (tag !== undefined) {
        kind = "literal";
        const close = text.indexOf(tag, at + tag.length);
        if (close >= 0) end = close + tag.length;
      }
    }
    if (kind === undefined) {
      at++;
      continue;
    }
    push("code", code, at);
    push(kind, at, end);
    at = end;
    code = end;
  }
  push("code", code, text.length);
  return pieces;
}

const dialect = new PgDialect();

/**
 * Whether a fragment is missing: none given, or one with nothing but
 * comments and white space, which a command takes as none.
 */
export const missing = (fragment: SQL | undefined): fragment is undefined =>
  fragment === undefined ||
  sqlPieces(dialect.sqlToQuery(fragment).sql).every(
    (piece) => piece.kind === "comment" || piece.text.trim() === "",
  );

/** A guard as a command reads it: a missing one holds of no row. */
export const held = (guard: Condition | undefined) =>
  missing(guard) ? sql`false` : guard;
