import { describe, expect, test } from "bun:test";
import { usableEnv } from "./env.ts";

const none = new Set<string>();

describe("which lines of env a session may take", () => {
  test("a line that is fine passes, and the others are left out one by one", () => {
    const result = usableEnv(
      {
        NODE_ENV: "test",
        lower_case: "a",
        "1ST": "a",
        PATH: "/tmp",
        GIT_DIR: "/tmp",
        SLACK_API_KEY: "a",
        PORT: "3000",
      },
      { connectionNames: new Set(["SLACK_API_KEY"]) },
    );
    expect(result).toEqual({
      env: { NODE_ENV: "test", PORT: "3000" },
      skipped: [
        { name: "lower_case", reason: "invalid_name" },
        { name: "1ST", reason: "invalid_name" },
        { name: "PATH", reason: "reserved" },
        { name: "GIT_DIR", reason: "reserved" },
        { name: "SLACK_API_KEY", reason: "secret_name" },
      ],
    });
  });

  test("every name the platform sets is refused, by name and by prefix", () => {
    const names = [
      "HTTPS_PROXY",
      "NODE_OPTIONS",
      "LD_PRELOAD",
      "ANTHROPIC_API_KEY",
      "WORKER_TOKEN",
    ];
    const result = usableEnv(
      Object.fromEntries(names.map((name) => [name, "a"])),
      { connectionNames: none },
    );
    expect(result.env).toEqual({});
    expect(result.skipped.map((skipped) => skipped.reason)).toEqual(
      names.map(() => "reserved"),
    );
  });

  test("a line that moves where libpq connects is left out, so a local login goes nowhere else", () => {
    const lines = {
      PGHOST: "db.example.com",
      PGHOSTADDR: "203.0.113.7",
      PGSERVICE: "prod",
      PGSERVICEFILE: "/workspace/repo/pg_service.conf",
      PGSYSCONFDIR: "/workspace/repo",
    };
    const result = usableEnv(lines, { connectionNames: none });
    expect(result.env).toEqual({});
    expect(result.skipped).toEqual(
      Object.keys(lines).map((name) => ({ name, reason: "reserved" })),
    );
  });

  test("the connection's name is secret_name only when the workspace has that connection; without it the sensitive name still holds the line back", () => {
    expect(
      usableEnv({ SLACK_API_KEY: "a" }, { connectionNames: none }).skipped,
    ).toEqual([{ name: "SLACK_API_KEY", reason: "looks_secret" }]);
    expect(
      usableEnv(
        { SLACK_API_KEY: "a" },
        { connectionNames: new Set(["SLACK_API_KEY"]) },
      ).skipped,
    ).toEqual([{ name: "SLACK_API_KEY", reason: "secret_name" }]);
  });

  describe("a value that looks like a secret", () => {
    const credential = () => `ghp_${crypto.randomUUID().replaceAll("-", "")}`;
    const reasonOf = (value: string, name = "SETTING") =>
      usableEnv({ [name]: value }, { connectionNames: none }).skipped[0]
        ?.reason ?? null;

    test("a credential-shaped value, and a value after a sensitive name", () => {
      expect(reasonOf(credential())).toBe("looks_secret");
      expect(reasonOf(`v${crypto.randomUUID()}`, "DB_PASSWORD")).toBe(
        "looks_secret",
      );
    });

    test("a login in a URL to another host", () => {
      expect(reasonOf("postgres://app:pw@db.example.com/app")).toBe(
        "looks_secret",
      );
      expect(reasonOf("https://token@example.com")).toBe("looks_secret");
    });

    test("a login in a URL to this machine is taken, with a port or without, in any case", () => {
      for (const host of [
        "localhost",
        "LOCALHOST:5432",
        "127.0.0.1:5432",
        "[::1]:5432",
      ]) {
        expect(reasonOf(`postgres://app:app@${host}/app_test`)).toBeNull();
      }
    });

    test("only the listed spellings of this machine are taken", () => {
      for (const url of [
        "postgres://app:app@localhost.example.com/app",
        "postgres://app:app@localhost@example.com/app",
        "postgres://app:app@127.0.0.10/app",
        "http://app:app@127.0.0.1.nip.io/app",
        "http://app:app@localhost./app",
        "http://app:app@127.0.0.2/app",
        "http://app:app@0.0.0.0/app",
        "http://app:app@[::ffff:127.0.0.1]/app",
      ]) {
        expect(reasonOf(url)).toBe("looks_secret");
      }
    });

    test("a value the URL parser reads as another host is another host", () => {
      const pw = crypto.randomUUID();
      for (const url of [
        `http://u:${pw}@evil.example\\@localhost/`,
        `https://u:${pw}@evil.example\\@127.0.0.1/`,
        ...[..." \t\n\v\f\r\u00a0\u2028\u200b\ufeff"].map(
          (unseen) => `http://u:${pw}@localhost${unseen}@evil.example/`,
        ),
        `postgres://u:${pw}@localhost @evil.example/app`,
        // Read as localhost: unseen characters alone end the exception.
        `http://u:${pw}@localhost\u200b/`,
        `http://u:${pw}@[unparsable`,
      ]) {
        expect(reasonOf(url)).toBe("looks_secret");
      }
      // Not a special scheme: a backslash is part of the login.
      expect(
        reasonOf(`postgres://u:${pw}@evil.example\\@localhost/`),
      ).toBeNull();
    });

    test("a query that sends libpq to another host ends the exception", () => {
      const pw = crypto.randomUUID();
      for (const tail of [
        "?host=evil.example",
        "?sslmode=require&hostaddr=203.0.113.7",
        "#x?host=evil.example",
        "?service=prod",
      ]) {
        expect(reasonOf(`postgres://u:${pw}@localhost/db${tail}`)).toBe(
          "looks_secret",
        );
      }
    });

    test("the exception is only for a value that starts with the URL", () => {
      const url = `postgres://u:${crypto.randomUUID()}@localhost/db`;
      expect(reasonOf(`evil.example/?x=${url}`)).toBe("looks_secret");
    });

    test("a format or ignorable character ends the exception wherever it stands", () => {
      const pw = crypto.randomUUID();
      // U+0600 is a format character only, U+034F ignorable only.
      for (const unseen of ["\u0600", "\u034f"]) {
        expect(reasonOf(`postgres://u:${pw}@localhost/a${unseen}b`)).toBe(
          "looks_secret",
        );
      }
    });

    test("an sslpassword in a URL or a connection string is a secret", () => {
      const pw = crypto.randomUUID();
      for (const value of [
        `postgres://localhost/db?sslpassword=${pw}`,
        `host=db.example.com sslpassword=${pw}`,
      ]) {
        expect(reasonOf(value)).toBe("looks_secret");
      }
      expect(
        reasonOf("postgres://localhost/db?sslpassword=&sslmode=require"),
      ).toBeNull();
    });

    test("a login to this machine that holds a credential is still a secret", () => {
      expect(reasonOf(`postgres://app:${credential()}@localhost/app`)).toBe(
        "looks_secret",
      );
    });

    test("a secret beside a local URL in the same value is still a secret", () => {
      expect(
        reasonOf(`postgres://app:app@localhost/app?key=${credential()}`),
      ).toBe("looks_secret");
    });

    test("plain values pass", () => {
      for (const value of [
        "test",
        "3000",
        "postgres://localhost:5432/app_test",
        "https://example.com/path",
        "http://[not a url",
        "a long sentence with no secret in it",
      ]) {
        expect(reasonOf(value)).toBeNull();
      }
    });

    test("the name is checked before the value", () => {
      expect(
        usableEnv({ PATH: credential() }, { connectionNames: none }).skipped,
      ).toEqual([{ name: "PATH", reason: "reserved" }]);
    });
  });

  test("what comes back never holds a value", () => {
    const value = `v${crypto.randomUUID()}`;
    const result = usableEnv(
      { lower: value, PATH: value, SLACK_API_KEY: value },
      { connectionNames: new Set(["SLACK_API_KEY"]) },
    );
    expect(JSON.stringify(result)).not.toContain(value);
  });
});
