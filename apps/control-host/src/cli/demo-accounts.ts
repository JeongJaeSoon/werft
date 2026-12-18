import { randomBytes, randomUUID } from "node:crypto";
import {
  PASSWORD_MIN_LENGTH,
  passwordSchema,
  scopesForRole,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  bootstrapAdmin,
  countUsers,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresInviteStore,
  type Database,
  issueSetupLink,
  memberships,
  users,
} from "@werft-ai/db";
import { createLogger, setLogIdentity } from "@werft-ai/observability";
import {
  callerFor,
  createAuthorizationPolicy,
  INVITE_TTL_MS,
  managingWrite,
} from "@werft-ai/platform";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  generateWebSessionToken,
  hashPassword,
  hashWebSessionToken,
  WEB_SESSION_TTL_MS,
  WEB_SESSIONS_PER_USER,
} from "../api/auth.ts";
import { generateInviteToken } from "../api/routes/access-control/invites.ts";
import { runReported, withJobDatabase } from "../job-database.ts";
import { LOG_SERVICES } from "../role-start.ts";

// The web console's demo sign-ins for a local development stack, the same
// on every machine (docs/quickstart.md "웹 콘솔 데모 계정"). Public on
// purpose: never reuse them anywhere real.
export const DEMO_PASSWORD = "demo-local-only";
export const DEMO_ACCOUNTS = [
  {
    email: "demo-owner@example.test",
    displayName: "Demo Owner",
    role: "admin",
  },
  {
    email: "demo-member@example.test",
    displayName: "Demo Member",
    role: "member",
  },
] as const satisfies readonly {
  email: string;
  displayName: string;
  role: WorkspaceRole;
}[];

/**
 * The demo accounts' password: DEMO_ACCOUNTS_PASSWORD when it is set (a
 * stack that must not use the public one sets it, through scripts/local.sh),
 * else the public DEMO_PASSWORD. A value that is set but no valid password
 * throws rather than falling back to the public one.
 */
export function demoPassword(env: Record<string, string | undefined>): string {
  const chosen = env.DEMO_ACCOUNTS_PASSWORD;
  if (chosen === undefined) return DEMO_PASSWORD;
  if (!passwordSchema.safeParse(chosen).success) {
    throw new Error(
      `DEMO_ACCOUNTS_PASSWORD must be a password of at least ${PASSWORD_MIN_LENGTH} characters`,
    );
  }
  return chosen;
}

// The compose postgres service, or a database on this machine.
const LOCAL_DATABASE_HOSTS = new Set([
  "postgres",
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

/**
 * Why this process must not create the demo accounts, or null. Only
 * scripts/local.sh sets DEMO_ACCOUNTS=local, and only on its own compose
 * stack; a database elsewhere is a real installation. So is any Kubernetes
 * pod: the flag alone must not open fixed passwords on a real database.
 */
export function demoAccountsRefusal(
  env: Record<string, string | undefined>,
): string | null {
  if (env.DEMO_ACCOUNTS !== "local") {
    return "DEMO_ACCOUNTS=local is not set; only scripts/local.sh creates demo accounts";
  }
  if (env.KUBERNETES_SERVICE_HOST) {
    return "this is a Kubernetes installation; demo accounts are for the local compose stack";
  }
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL ?? "");
  } catch {
    return "DATABASE_URL is missing or not a URL";
  }
  // pg lets the query (host, hostaddr, connectionString) override the
  // URL's own host; the compose DSN has no query at all.
  if (url.search !== "") {
    return "DATABASE_URL carries query options";
  }
  const host = url.hostname;
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !LOCAL_DATABASE_HOSTS.has(host)
  ) {
    return `DATABASE_URL points at ${host}, not the local compose postgres`;
  }
  return null;
}

export type DemoAccountOutcome = {
  email: string;
  outcome: "created" | "exists";
};

async function findUserId(db: Database, email: string) {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  return row?.id ?? null;
}

// The demo admin when it is live, else the longest-standing live admin.
async function liveAdmin(db: Database, preferEmail: string) {
  const rows = await db
    .select({
      userId: memberships.userId,
      workspaceId: memberships.workspaceId,
      email: users.email,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(memberships.role, "admin"),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .orderBy(asc(memberships.createdAt), asc(memberships.userId));
  return rows.find((row) => row.email === preferEmail) ?? rows[0] ?? null;
}

/**
 * Adds whichever demo account is missing and leaves every existing row
 * alone, so running it again changes nothing. An empty installation gets
 * the admin the way a bootstrap would; anything else is invited and
 * accepted, as an admin inviting from the web console would.
 */
export async function seedDemoAccounts(
  db: Database,
  password: string = DEMO_PASSWORD,
): Promise<DemoAccountOutcome[]> {
  const passwordHash = await hashPassword(password);
  const outcomes: DemoAccountOutcome[] = [];
  for (const account of DEMO_ACCOUNTS) {
    if ((await findUserId(db, account.email)) !== null) {
      outcomes.push({ email: account.email, outcome: "exists" });
      continue;
    }
    if (account === DEMO_ACCOUNTS[0]) {
      // Emptiness is re-read under bootstrap's own lock: a user arriving in
      // between would turn bootstrapAdmin into recovery.
      const bootstrapped = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('auth.bootstrap'))`,
        );
        if ((await countUsers(tx)) > 0) return false;
        // The seed is its own setup link, issued and spent in this transaction.
        const setupTokenHash = hashWebSessionToken(
          randomBytes(32).toString("base64url"),
        );
        await issueSetupLink(tx, {
          id: randomUUID(),
          tokenHash: setupTokenHash,
          email: account.email,
          ttlMs: 60_000,
        });
        await bootstrapAdmin(tx, {
          userId: randomUUID(),
          email: account.email,
          passwordHash,
          displayName: account.displayName,
          workspaceId: randomUUID(),
          workspaceSlug: "demo",
          workspaceName: "Demo",
          setupTokenHash,
          receiptId: randomUUID(),
          // Made at startup, not in a request.
          requestId: null,
          loginMethodId: randomUUID(),
        });
        return true;
      });
      if (bootstrapped) {
        outcomes.push({ email: account.email, outcome: "created" });
        continue;
      }
    }
    const admin = await liveAdmin(db, DEMO_ACCOUNTS[0].email);
    if (!admin) {
      // Bootstrapping here would be recovery, which ends every session.
      throw new Error(
        "the installation has users but no live admin to invite the demo accounts",
      );
    }
    const store = createPostgresInviteStore(db);
    const inviteToken = generateInviteToken();
    const id = randomUUID();
    const caller = callerFor(
      {
        kind: "user",
        id: admin.userId,
        workspace_id: admin.workspaceId,
        role: "admin",
        scopes: [...scopesForRole("admin")],
      },
      { kind: "web" },
      randomUUID(),
    );
    // The admin's invite as the console's: the policy decides, the store keeps it.
    const { actor, decision } = await managingWrite(
      createAuthorizationPolicy({
        identity: createDatabaseIdentityReader(db),
        decisions: createPostgresDecisionLog(db),
      }),
      caller,
    );
    const invited = await store.createInvite({
      decision,
      id,
      actor,
      email: account.email,
      role: account.role,
      tokenHash: hashWebSessionToken(inviteToken),
      ttlMs: INVITE_TTL_MS,
      receiptId: randomUUID(),
    });
    if (invited.outcome !== "created") {
      throw new Error(`inviting ${account.email}: ${invited.outcome}`);
    }
    const accepted = await store.acceptInvite({
      tokenHash: hashWebSessionToken(inviteToken),
      account: {
        kind: "new",
        userId: randomUUID(),
        passwordHash,
        displayName: account.displayName,
        loginMethodId: randomUUID(),
      },
      session: {
        id: randomUUID(),
        tokenHash: hashWebSessionToken(generateWebSessionToken()),
        ttlMs: WEB_SESSION_TTL_MS,
        userAgent: "scripts/local.sh demo-accounts",
        maxLive: WEB_SESSIONS_PER_USER,
      },
      receiptId: randomUUID(),
      requestId: null,
    });
    if (accepted.outcome !== "accepted") {
      throw new Error(`accepting ${account.email}: ${accepted.outcome}`);
    }
    outcomes.push({ email: account.email, outcome: "created" });
  }
  return outcomes;
}

async function main(): Promise<void> {
  const refusal = demoAccountsRefusal(process.env);
  if (refusal) {
    console.error(`demo accounts refused: ${refusal}`);
    process.exitCode = 2;
    return;
  }
  const password = demoPassword(process.env);
  await withJobDatabase(
    "demo-accounts",
    process.env.DATABASE_URL ?? "",
    createLogger(),
    async ({ db }) => {
      for (const { email, outcome } of await seedDemoAccounts(db, password)) {
        console.log(`${outcome} ${email}`);
      }
    },
  );
}

if (import.meta.main) {
  setLogIdentity({ service: LOG_SERVICES.cli });
  await runReported(main);
}
