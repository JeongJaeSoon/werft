import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import {
  createLogger,
  MemoryLogSink,
  setLogIdentity,
} from "@werft-ai/observability";
import { MIGRATE_SERVICE as ROLE_STEP_SERVICE } from "./app-role.ts";
import {
  COMPOSE_DEFAULT_OWNER_PASSWORD,
  MIGRATE_SERVICE,
  main,
  migrateDatabase,
} from "./migrate.ts";

afterEach(() => setLogIdentity(undefined));

test("the migrate step and the role step after it name their lines alike", () => {
  expect(MIGRATE_SERVICE).toBe("werft-migrate");
  expect(ROLE_STEP_SERVICE).toBe(MIGRATE_SERVICE);
});

test("migrate.ts loads nothing from app-role.ts: compose mounts that file from the checkout, so a rollback runs this one beside an app-role.ts of another release", async () => {
  const source = await Bun.file(join(import.meta.dir, "migrate.ts")).text();
  const loaded = new Bun.Transpiler({ loader: "ts" })
    .scanImports(source)
    .map(({ path }) => path.replace(/\.ts$/, ""));
  expect(loaded).toContain("./pool");
  expect(loaded).not.toContain("./app-role");
});

test("db:migrate names its lines werft-migrate, at the image's version", async () => {
  await expect(main({ WERFT_VERSION: "v7.7.7" })).rejects.toThrow(
    "DATABASE_URL is required",
  );
  const sink = new MemoryLogSink();
  createLogger({ sinks: [sink] }).info("db.migrate.noop");

  expect(sink.records[0]).toMatchObject({
    service: "werft-migrate",
    version: "v7.7.7",
  });
});

describe("the database owner's password on a Compose installation", () => {
  // Nothing answers there: a migrate past the check fails to connect.
  const migrateWith = async (
    ownerPassword: string,
    more: Record<string, string> = {},
  ): Promise<string> =>
    main({
      DATABASE_URL: `postgresql://postgres:${ownerPassword}@127.0.0.1:1/sessions`,
      POSTGRES_APP_PASSWORD: randomBytes(16).toString("hex"),
      ...more,
    }).then(
      () => "migrated",
      (error: Error) => error.message,
    );
  const REFUSED = "Refusing to migrate, nothing was changed";

  test("the value refused is every fallback compose.core.yml has for it", async () => {
    const core = await Bun.file(
      join(import.meta.dir, "../../../infra/compose.core.yml"),
    ).text();
    const fallbacks = [
      ...core.matchAll(/\$\{POSTGRES_PASSWORD:-([^}]*)\}/g),
    ].map((match) => match[1]);
    expect(fallbacks.length).toBeGreaterThan(0);
    for (const fallback of fallbacks)
      expect(fallback).toBe(COMPOSE_DEFAULT_OWNER_PASSWORD);
  });

  test("blank or the public default stops before the database is asked, saying what to change and in what order", async () => {
    for (const password of ["", COMPOSE_DEFAULT_OWNER_PASSWORD]) {
      const said = await migrateWith(password);
      expect(said).toStartWith(REFUSED);
      expect(said).toContain("POSTGRES_PASSWORD");
      expect(said.indexOf("docker compose exec postgres")).toBeGreaterThan(0);
      expect(said.indexOf("docker compose exec postgres")).toBeLessThan(
        said.indexOf("set POSTGRES_PASSWORD to the same value"),
      );
      expect(said).not.toContain("postgresql://");
      expect(said).not.toMatch(
        new RegExp(`\\b${COMPOSE_DEFAULT_OWNER_PASSWORD}\\b`),
      );
    }
    expect(
      await migrateWith(COMPOSE_DEFAULT_OWNER_PASSWORD, {
        INSTALLATION_PROFILE: "production",
      }),
    ).toStartWith(REFUSED);
  });

  test("a value of its own, a test stack, the chart and a migrate run by hand go on to the database", async () => {
    for (const said of [
      await migrateWith(randomBytes(16).toString("hex")),
      await migrateWith(COMPOSE_DEFAULT_OWNER_PASSWORD, {
        INSTALLATION_PROFILE: "test",
      }),
      await migrateWith(COMPOSE_DEFAULT_OWNER_PASSWORD, {
        APP_DATABASE_URL: "postgresql://werft_app@127.0.0.1:1/sessions",
      }),
      await migrateWith(COMPOSE_DEFAULT_OWNER_PASSWORD, {
        POSTGRES_APP_PASSWORD: "",
      }),
    ]) {
      expect(said).not.toBe("migrated");
      expect(said).not.toContain("Refusing");
    }
  });
});

test("a database that accepts the connection but never answers fails the migrate", async () => {
  const sockets: Socket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  try {
    const started = performance.now();
    await expect(
      migrateDatabase(`postgresql://user:pw@127.0.0.1:${port}/sessions`, {
        logger: createLogger({ sinks: [new MemoryLogSink()] }),
        timeouts: { connectMs: 200, statementMs: 1_000, queryMs: 2_000 },
      }),
    ).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(5_000);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
});
