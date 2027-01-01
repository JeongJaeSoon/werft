import { describe, expect, test } from "bun:test";
import {
  currentPasswordAccepted,
  PasswordSignIn,
  passwordClosedTo,
  passwordLoginAccepted,
  type StorageCall,
} from "./password-sign-in.ts";
import {
  BootstrapDoneError,
  type BootstrapInput,
  type ConsumePasswordResetInput,
  type IdentityUser,
  type LiveMembership,
  SetupLinkEmailMismatchError,
  SetupLinkInvalidError,
} from "./ports/identity-store.ts";
import type {
  LoginSettingsRecord,
  PasswordLogin,
} from "./ports/login-settings-store.ts";

const direct: StorageCall = (work) => work();

function userWith(passwordHash: string | null): IdentityUser {
  return {
    id: crypto.randomUUID(),
    email: "ada@example.com",
    passwordHash,
    displayName: "Ada",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    disabledAt: null,
  };
}

const membership = (): LiveMembership => ({
  workspaceId: crypto.randomUUID(),
  role: "member",
});

function rules(passwordLogin: PasswordLogin, emergencyUserId: string | null) {
  return {
    read: async () =>
      ({
        passwordLogin,
        emergencyLogin: {
          userId: emergencyUserId,
          email: null,
          ready: true,
          blocked: false,
        },
        enabledProviders: 1,
      }) satisfies LoginSettingsRecord,
  };
}

/** A hash "h:<password>" matches that password only. */
const hashes = {
  hash: async (password: string) => `h:${password}`,
  verify: async (password: string, storedHash: string | null) =>
    storedHash === `h:${password}`,
};

function signInWith(options: {
  user?: IdentityUser | null;
  live?: LiveMembership | null;
  loginSettings?: ReturnType<typeof rules>;
  bootstrap?: (input: BootstrapInput) => Promise<never>;
}) {
  const calls: string[] = [];
  const verified: (string | null)[] = [];
  const identity = {
    findUserForLogin: async () => {
      calls.push("findUserForLogin");
      return options.user ?? null;
    },
    findLiveMembership: async () => {
      calls.push("findLiveMembership");
      return options.live ?? null;
    },
    setupLinkIsLive: async () => true,
    bootstrap:
      options.bootstrap ??
      (async (): Promise<never> => {
        throw new Error("unexpected");
      }),
    consumePasswordReset: async () => null,
  };
  const service = new PasswordSignIn({
    identity,
    loginSettings: options.loginSettings,
    hashes: {
      hash: hashes.hash,
      verify: async (password, storedHash) => {
        verified.push(storedHash);
        return hashes.verify(password, storedHash);
      },
    },
    storage: direct,
  });
  return { service, calls, verified, identity };
}

describe("passwordClosedTo", () => {
  test("no login rules: never closed", async () => {
    expect(await passwordClosedTo(undefined, null, direct)).toBe(false);
  });

  test("passwords on: open to everyone", async () => {
    expect(await passwordClosedTo(rules("on", null), null, direct)).toBe(false);
  });

  test("emergency only: closed to everyone but the primary owner", async () => {
    const admin = crypto.randomUUID();
    const other = crypto.randomUUID();
    const loginSettings = rules("emergency_only", admin);
    expect(await passwordClosedTo(loginSettings, admin, direct)).toBe(false);
    expect(await passwordClosedTo(loginSettings, other, direct)).toBe(true);
    expect(await passwordClosedTo(loginSettings, null, direct)).toBe(true);
  });

  test("emergency only with no primary owner: closed to an unknown account too", async () => {
    expect(
      await passwordClosedTo(rules("emergency_only", null), null, direct),
    ).toBe(true);
  });

  test("the read goes through the host's storage call", async () => {
    const outage = new Error("storage down");
    const storage: StorageCall = async () => {
      throw outage;
    };
    await expect(
      passwordClosedTo(rules("on", null), null, storage),
    ).rejects.toBe(outage);
  });
});

describe("PasswordSignIn.check and passwordLoginAccepted", () => {
  test("the right password with a live workspace is accepted", async () => {
    const user = userWith("h:right");
    const live = membership();
    const { service } = signInWith({ user, live });
    const check = await service.check(user.email, "right");
    expect(passwordLoginAccepted(check)).toEqual({
      user,
      membership: live,
      verifiedPasswordHash: "h:right",
    });
  });

  test("a wrong password is refused and the membership is not read", async () => {
    const user = userWith("h:right");
    const { service, calls } = signInWith({ user, live: membership() });
    const check = await service.check(user.email, "wrong");
    expect(check.verified).toBe(false);
    expect(passwordLoginAccepted(check)).toBeNull();
    expect(calls).toEqual(["findUserForLogin"]);
  });

  test("no such account: the hash is still checked, against null", async () => {
    const { service, verified } = signInWith({ user: null });
    const check = await service.check("nobody@example.com", "any");
    expect(verified).toEqual([null]);
    expect(check).toEqual({ found: null, verified: false, live: null });
    expect(passwordLoginAccepted(check)).toBeNull();
  });

  test("a user with no live workspace fails like a wrong password", async () => {
    const user = userWith("h:right");
    const { service } = signInWith({ user, live: null });
    const check = await service.check(user.email, "right");
    expect(check.verified).toBe(true);
    expect(passwordLoginAccepted(check)).toBeNull();
  });

  test("passwords closed to this person: the right password is checked and dropped", async () => {
    const user = userWith("h:right");
    const { service, calls, verified } = signInWith({
      user,
      live: membership(),
      loginSettings: rules("emergency_only", crypto.randomUUID()),
    });
    const check = await service.check(user.email, "right");
    expect(verified).toEqual(["h:right"]);
    expect(check.verified).toBe(false);
    expect(calls).toEqual(["findUserForLogin"]);
    expect(passwordLoginAccepted(check)).toBeNull();
  });

  test("the primary owner still signs in while passwords are closed", async () => {
    const user = userWith("h:right");
    const live = membership();
    const { service } = signInWith({
      user,
      live,
      loginSettings: rules("emergency_only", user.id),
    });
    const check = await service.check(user.email, "right");
    expect(passwordLoginAccepted(check)?.membership).toEqual(live);
  });

  test("an account with no password is refused even when verified says yes", () => {
    expect(
      passwordLoginAccepted({
        found: userWith(null),
        verified: true,
        live: membership(),
      }),
    ).toBeNull();
  });
});

describe("currentPasswordAccepted", () => {
  test("the right password of the same user answers its hash", async () => {
    const user = userWith("h:now");
    const { service } = signInWith({ user });
    const check = await service.checkCurrent(user.email, "now");
    expect(currentPasswordAccepted(check, user.id)).toBe("h:now");
  });

  test("a wrong password is refused", async () => {
    const user = userWith("h:now");
    const { service } = signInWith({ user });
    const check = await service.checkCurrent(user.email, "before");
    expect(currentPasswordAccepted(check, user.id)).toBeNull();
  });

  test("another user's account under the address is refused", async () => {
    const user = userWith("h:now");
    const { service } = signInWith({ user });
    const check = await service.checkCurrent(user.email, "now");
    expect(currentPasswordAccepted(check, crypto.randomUUID())).toBeNull();
  });

  test("no password, or no account, is refused", () => {
    const passwordless = userWith(null);
    expect(
      currentPasswordAccepted(
        { found: passwordless, verified: true },
        passwordless.id,
      ),
    ).toBeNull();
    expect(
      currentPasswordAccepted(
        { found: null, verified: true },
        crypto.randomUUID(),
      ),
    ).toBeNull();
  });

  test("no account, or no password: the hash is still checked, against null", async () => {
    const absent = signInWith({ user: null });
    const noAccount = await absent.service.checkCurrent(
      "nobody@example.com",
      "any",
    );
    expect(absent.verified).toEqual([null]);
    expect(noAccount).toEqual({ found: null, verified: false });

    const passwordless = userWith(null);
    const linked = signInWith({ user: passwordless });
    const noPassword = await linked.service.checkCurrent(
      passwordless.email,
      "any",
    );
    expect(linked.verified).toEqual([null]);
    expect(noPassword).toEqual({ found: passwordless, verified: false });
    expect(currentPasswordAccepted(noPassword, passwordless.id)).toBeNull();
  });

  test("closed passwords do not apply to the current-password check", async () => {
    const user = userWith("h:now");
    const { service } = signInWith({
      user,
      loginSettings: rules("emergency_only", crypto.randomUUID()),
    });
    const check = await service.checkCurrent(user.email, "now");
    expect(currentPasswordAccepted(check, user.id)).toBe("h:now");
  });
});

describe("PasswordSignIn.bootstrap", () => {
  const input = (): Omit<BootstrapInput, "passwordHash"> => ({
    userId: crypto.randomUUID(),
    email: "ada@example.com",
    displayName: "Ada",
    workspaceId: crypto.randomUUID(),
    workspaceSlug: "acme",
    workspaceName: "Acme",
    setupTokenHash: new Uint8Array([1, 2, 3]),
    receiptId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    loginMethodId: crypto.randomUUID(),
  });

  test("hands the store the hash of the password, not the password", async () => {
    let seen: BootstrapInput | undefined;
    const user = userWith("h:first");
    const workspace = {
      id: crypto.randomUUID(),
      slug: "acme",
      name: "Acme",
      settings: {},
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const service = new PasswordSignIn({
      identity: {
        ...signInWith({}).identity,
        bootstrap: async (given) => {
          seen = given;
          return { user, workspace, recovered: false };
        },
      },
      loginSettings: undefined,
      hashes,
      storage: direct,
    });
    const given = input();
    expect(await service.bootstrap(given, "first")).toEqual({
      outcome: "done",
      user,
      workspace,
      recovered: false,
    });
    expect(seen).toEqual({ ...given, passwordHash: "h:first" });
  });

  test("each refusal of the store becomes its outcome", async () => {
    const cases = [
      [new BootstrapDoneError(), "already_done"],
      [new SetupLinkInvalidError(), "link_invalid"],
      [new SetupLinkEmailMismatchError(), "email_mismatch"],
    ] as const;
    for (const [error, outcome] of cases) {
      const { service } = signInWith({
        bootstrap: async () => {
          throw error;
        },
      });
      expect(await service.bootstrap(input(), "first")).toEqual({ outcome });
    }
  });

  test("any other failure is thrown as it is", async () => {
    const outage = new Error("storage down");
    const { service } = signInWith({
      bootstrap: async () => {
        throw outage;
      },
    });
    await expect(service.bootstrap(input(), "first")).rejects.toBe(outage);
  });
});

describe("PasswordSignIn.resetPassword", () => {
  test("spends the link with the hash of the new password and answers the store", async () => {
    let seen: ConsumePasswordResetInput | undefined;
    const answer = {
      outcome: "reset" as const,
      userId: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
    };
    const service = new PasswordSignIn({
      identity: {
        ...signInWith({}).identity,
        consumePasswordReset: async (given) => {
          seen = given;
          return answer;
        },
      },
      loginSettings: undefined,
      hashes,
      storage: direct,
    });
    const given = {
      tokenHash: new Uint8Array([9]),
      receiptId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
    };
    expect(await service.resetPassword(given, "new")).toEqual(answer);
    expect(seen).toEqual({ ...given, passwordHash: "h:new" });
  });
});
