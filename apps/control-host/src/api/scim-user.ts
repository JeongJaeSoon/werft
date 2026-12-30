// A SCIM 2.0 user (RFC 7643) as the services that send one write it, and the
// account Werft keeps of it. What Werft has no use for is let through unread.
import { emailSchema, normalizeEmail } from "@werft-ai/contracts";
import type { DirectoryAccount, DirectoryPerson } from "@werft-ai/platform";
import { z } from "zod";
import { ApiHttpError } from "./app.ts";

const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";

const CODES = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  404: "NOT_FOUND",
  409: "ALREADY_EXISTS",
} as const;

export class ScimError extends ApiHttpError {
  constructor(
    status: keyof typeof CODES,
    detail: string,
    readonly scimType?: "invalidFilter" | "invalidValue" | "uniqueness",
  ) {
    super(status, CODES[status], detail);
  }
}

// Entra writes a boolean as "True" and "False" too.
const flag = z.union([
  z.boolean(),
  z
    .string()
    .regex(/^(true|false)$/i)
    .transform((text) => text.toLowerCase() === "true"),
]);
const text = z.string().max(1024);
/** Sent empty by a service that has none. */
const optional = text.nullish().transform((value) => value || undefined);

const userSchema = z.object({
  userName: text.trim().min(1),
  externalId: optional,
  displayName: optional,
  name: z
    .object({ formatted: optional, givenName: optional, familyName: optional })
    .nullish(),
  emails: z
    .array(
      z.object({ value: optional, type: optional, primary: flag.nullish() }),
    )
    .nullish(),
  active: flag.nullish(),
});

const invalid = (what: string) =>
  new ScimError(400, `${what} is not valid`, "invalidValue");
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An account a service sent whole. An attribute in another case is refused, as
 * one left unread would be taken for one it did not send.
 */
export function wholeAccountOf(
  user: unknown,
  was: boolean | null = null,
): DirectoryAccount {
  for (const name of isObject(user) ? Object.keys(user) : []) {
    if ((spelled(TOP, name) ?? name) !== name) throw invalid(name);
  }
  return accountOf(user, was);
}

/** An account of what a service said; `was` stays where it says no `active`. */
function accountOf(user: unknown, was: boolean | null): DirectoryAccount {
  const parsed = userSchema.safeParse(user);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw invalid(issue?.path.join(".") || "The user");
  }
  const { userName, externalId, displayName, name, active } = parsed.data;
  const emails = (parsed.data.emails ?? []).flatMap(
    ({ value, type, primary }) =>
      value === undefined
        ? []
        : [{ value, ...(type && { type }), ...(primary && { primary }) }],
  );
  // Its own address, and no other it lists: one may be a shared mailbox, or
  // somebody else's.
  const own = emails.find(({ primary }) => primary) ?? emails[0];
  const addresses = [userName, own?.value ?? ""]
    .map(normalizeEmail)
    .filter((address) => emailSchema.safeParse(address).success);
  return {
    externalId: externalId ?? null,
    userName,
    profile: {
      ...(displayName && { displayName }),
      ...(name && { name }),
      ...(emails.length > 0 && { emails }),
    },
    addresses: [...new Set(addresses)],
    active: active ?? was,
  };
}

type Attributes = Record<string, unknown>;
const attributesOf = (person: DirectoryPerson): Attributes => ({
  userName: person.userName,
  externalId: person.externalId,
  ...person.profile,
  active: person.active,
});

const patchSchema = z.object({
  Operations: z.array(
    z.object({
      op: z
        .string()
        .transform((op) => op.toLowerCase())
        .pipe(z.enum(["add", "replace", "remove"])),
      path: z.string().nullish(),
      value: z.unknown(),
    }),
  ),
});

const TOP = [
  "userName",
  "externalId",
  "displayName",
  "active",
  "name",
  "emails",
];
const NAMES = ["formatted", "givenName", "familyName"];
const spelled = (names: string[], given: string) =>
  names.find((name) => name.toLowerCase() === given.toLowerCase());

/** The account after a PATCH (RFC 7644 3.5.2). */
export function patchedAccount(
  person: DirectoryPerson,
  body: unknown,
): DirectoryAccount {
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    throw new ScimError(400, "The operations are not valid", "invalidValue");
  }
  const user = attributesOf(person);
  const set = (path: string, value: unknown) => {
    const bare = path.toLowerCase().startsWith(`${USER_SCHEMA.toLowerCase()}:`)
      ? path.slice(USER_SCHEMA.length + 1)
      : path;
    const top = spelled(TOP, bare);
    if (top !== undefined) {
      user[top] = value;
      return;
    }
    const part = /^name\.(\w+)$/i.exec(bare)?.[1];
    const name = part && spelled(NAMES, part);
    if (name) {
      const names = user.name ?? {};
      if (!isObject(names)) throw invalid("name");
      user.name = { ...names, [name]: value };
      return;
    }
    const type = /^emails\[type eq "([^"]+)"\]\.value$/i.exec(bare)?.[1];
    if (type !== undefined) {
      const emails = user.emails ?? [];
      if (!Array.isArray(emails) || !emails.every(isObject)) {
        throw invalid("emails");
      }
      const its = emails.find((email) => email.type === type);
      user.emails = its
        ? emails.map((email) => (email === its ? { ...its, value } : email))
        : [...emails, { type, value }];
    }
  };
  for (const { op, path, value } of parsed.data.Operations) {
    if (path) set(path, op === "remove" ? undefined : value);
    else if (op !== "remove" && isObject(value)) {
      for (const [name, one] of Object.entries(value)) set(name, one);
    } else throw invalid("An operation with no path");
  }
  return accountOf(user, person.active);
}

export const resourceOf = (person: DirectoryPerson, base: string) => ({
  schemas: [USER_SCHEMA],
  id: person.id,
  ...(person.externalId !== null && { externalId: person.externalId }),
  userName: person.userName,
  ...person.profile,
  // Not known until the service says it, and then not told as if it were.
  ...(person.active !== null && { active: person.active }),
  meta: {
    resourceType: "User",
    created: person.createdAt.toISOString(),
    lastModified: person.updatedAt.toISOString(),
    location: `${base}/Users/${person.id}`,
  },
});

/** `userName eq "x"` or `externalId eq "x"`; Entra leaves the quotes out of some. */
export function filterOf(filter: string | undefined) {
  if (filter === undefined) return null;
  const [, name = "", quoted, bare] =
    /^\s*(\w+)\s+eq\s+(?:("(?:[^"\\]|\\.)*")|(\S+))\s*$/i.exec(filter) ?? [];
  const by = spelled(["userName", "externalId"], name);
  if (by !== "userName" && by !== "externalId") {
    throw new ScimError(
      400,
      "Only `eq` on userName or externalId is supported",
      "invalidFilter",
    );
  }
  const wrong = () =>
    new ScimError(400, "The filter is not valid", "invalidFilter");
  let value: string;
  try {
    value = String(quoted === undefined ? bare : JSON.parse(quoted));
  } catch {
    throw wrong();
  }
  // No stored text has one, and PostgreSQL refuses to be asked for it.
  if (value.includes("\0")) throw wrong();
  return { by, value } as const;
}
