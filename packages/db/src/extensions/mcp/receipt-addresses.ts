import { type SQL, sql } from "drizzle-orm";

/**
 * What a receipt keeps of an address. Of an MCP server's and a model
 * connection's, the server it leads to: scheme, host and port. Of a
 * repository's, all but the userinfo, the query and the fragment. It is
 * written that way (receipt-writes.ts), and read that way wherever a receipt
 * leaves the database: `receiptResultRead` for the API, `receiptRowShown`
 * for the audit export. Of a person's mail address it keeps nothing; the
 * account on GitHub that called an agent it keeps, and no reader is told it.
 */

type Kept = {
  /** The `result` field that holds the address. */
  readonly field: string;
  readonly operations: readonly string[];
  readonly shown: (address: string) => string | null;
  readonly shownInSql: (address: SQL) => SQL;
};

type ResultOf = { readonly operation: unknown; readonly result?: unknown };

const serverOf = (address: string) =>
  URL.canParse(address) ? new URL(address).origin : null;

const serverOfInSql = (address: SQL) => sql`lower(
  substring(${address} from '^[A-Za-z][A-Za-z0-9+.-]*://')
  || substring(${address} from '^[^:]+://(?:[^/?#\\\\]*@)?([^/?#\\\\@]+)'))`;

const QUERY_OR_FRAGMENT = "[?#].*$";
const USERINFO = "^([A-Za-z][A-Za-z0-9+.-]*://)?[^/\\\\]*@";
// What is left names a host and at most a port, or, with no scheme, is Git's
// `host:path` or a path. Anything else was cut in the wrong place and is no
// address.
const ADDRESS =
  "^([A-Za-z][A-Za-z0-9+.-]*://([^\\[\\]/\\\\:@]*|\\[[0-9A-Fa-f:.]+\\])(:[0-9]*)?([/\\\\].*)?|[^/\\\\:]*(:[^/].*|[/\\\\].*)?)$";

/** A repository's address as its receipts are written with it. */
export function repositoryAddressInReceipt(address: string): string | null {
  const kept = address
    .replace(new RegExp(QUERY_OR_FRAGMENT, "s"), "")
    .replace(new RegExp(USERINFO), "$1");
  return new RegExp(ADDRESS, "s").test(kept) ? kept : null;
}

const repositoryAddressInSql = (address: SQL) => sql`substring(
  regexp_replace(regexp_replace(${address}, ${QUERY_OR_FRAGMENT}, ''),
    ${USERINFO}, '\\1')
  from ${ADDRESS})`;

const SERVER = { shown: serverOf, shownInSql: serverOfInSql };
const REPOSITORY = {
  shown: repositoryAddressInReceipt,
  shownInSql: repositoryAddressInSql,
};

const KEPT: readonly Kept[] = [
  {
    ...SERVER,
    field: "url",
    operations: [
      "create_workspace_mcp_server",
      "delete_workspace_mcp_server",
      "import_mcp_server",
      "create_mcp_server",
    ],
  },
  {
    ...SERVER,
    field: "endpoint",
    operations: [
      "import_connection",
      "create_connection",
      "disable_connection",
      "enable_connection",
    ],
  },
  {
    ...REPOSITORY,
    field: "url",
    operations: [
      "import_repository",
      "add_repository",
      "resolve_repository",
      "set_repository_branch",
      "register_skill_repository",
    ],
  },
  { ...REPOSITORY, field: "remote_url", operations: ["push"] },
];

const MAIL_ADDRESS = {
  operation: "connect_login_directory",
  field: "account_email",
};

const OUTSIDE_ACCOUNT = {
  operation: "github_mention",
  fields: ["github_user_id", "github_login"],
};

/** An MCP server's address as its receipts are written with it. */
export function mcpAddressInReceipt(url: string) {
  const at = new URL(url);
  const port = at.port || (at.protocol === "https:" ? "443" : "80");
  return { url: at.origin, host_port: `${at.hostname}:${port}` };
}

/**
 * A receipt's `result` as it is written. An address that does not parse is
 * null.
 */
export function receiptResultShown(row: ResultOf): unknown {
  const result = row.result as Record<string, unknown> | null | undefined;
  if (row.operation === MAIL_ADDRESS.operation && result) {
    const { [MAIL_ADDRESS.field]: _, ...rest } = result;
    return rest;
  }
  const kept = KEPT.find(({ operations }) =>
    operations.some((operation) => operation === row.operation),
  );
  const address = kept && result?.[kept.field];
  if (kept === undefined || address === undefined) return result;
  return {
    ...result,
    [kept.field]: typeof address === "string" ? kept.shown(address) : null,
  };
}

/** A receipt's `result` as a reader is given it. */
export function receiptResultRead(row: ResultOf): unknown {
  const shown = receiptResultShown(row);
  if (row.operation !== OUTSIDE_ACCOUNT.operation || !shown) return shown;
  return Object.fromEntries(
    Object.entries(shown).filter(
      ([field]) => !OUTSIDE_ACCOUNT.fields.includes(field),
    ),
  );
}

/**
 * The same of the receipt `t`, as jsonb: the export prints rows in the
 * database, where a number keeps its digits.
 */
export function receiptRowShown(): SQL {
  const cases = KEPT.map(({ field, operations, shownInSql }) => {
    const address = sql`(t.result ->> ${field}::text)`;
    return sql`WHEN t.operation IN (${sql.join(
      operations.map((operation) => sql`${operation}`),
      sql`, `,
    )}) AND ${address} IS NOT NULL
    THEN jsonb_set(to_jsonb(t), ARRAY['result', ${field}::text],
      coalesce(to_jsonb(${shownInSql(address)}), 'null'::jsonb))`;
  });
  return sql`CASE ${sql.join(cases, sql` `)}
    WHEN t.operation = ${MAIL_ADDRESS.operation}
    THEN to_jsonb(t) #- ARRAY['result', ${MAIL_ADDRESS.field}::text]
    WHEN t.operation = ${OUTSIDE_ACCOUNT.operation}
    THEN to_jsonb(t) ${sql.join(
      OUTSIDE_ACCOUNT.fields.map(
        (field) => sql`#- ARRAY['result', ${field}::text]`,
      ),
      sql` `,
    )}
    ELSE to_jsonb(t) END`;
}
