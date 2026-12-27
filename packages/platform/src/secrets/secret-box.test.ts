import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { fakeKeyWrapper } from "../testing/fake-key-wrapper.ts";
import {
  openSecret,
  type SecretAadFields,
  type SecretBox,
  SecretDecryptError,
  SecretKey,
  sealSecret,
  secretContext,
} from "./secret-cipher.ts";
import {
  isKeyServiceAway,
  KeyServiceError,
  newDataKey,
  WORK_KEY_CONTEXT,
  wrappedKeyBox,
} from "./wrapped-key-box.ts";

// One suite for every way an installation keeps its values, then what only
// the wrapped way does.

const fieldsOf = (over: Partial<SecretAadFields> = {}): SecretAadFields => ({
  id: crypto.randomUUID(),
  workspaceId: crypto.randomUUID(),
  ownerRef: "workspace",
  purpose: "slack_bot_token",
  secretVersion: 1,
  keyVersion: 1,
  ...over,
});
const newValue = () => randomBytes(24).toString("base64url");

const sealIn = (box: SecretBox, fields: SecretAadFields, value: string) =>
  box.withKeysAtHand(async (keys) => sealSecret(keys, fields, value));
const openIn = (
  box: SecretBox,
  fields: SecretAadFields,
  sealed: Awaited<ReturnType<typeof sealIn>>,
) => box.withKeysAtHand(async (keys) => openSecret(keys, fields, sealed));

async function wrappedScene(now: () => number = Date.now) {
  const wrapper = fakeKeyWrapper();
  const workKey = await wrapper.wrap(newDataKey(), WORK_KEY_CONTEXT);
  wrapper.calls.length = 0;
  const open = (clock = now) => wrappedKeyBox(wrapper, workKey, { now: clock });
  return { wrapper, box: open(), open };
}

/** A box, and another of the same installation in another process. */
const WAYS: [string, () => Promise<[SecretBox, SecretBox]>][] = [
  [
    "the key itself",
    async () => {
      const hex = randomBytes(32).toString("hex");
      return [SecretKey.fromHex(hex, "test"), SecretKey.fromHex(hex, "test")];
    },
  ],
  [
    "a key service's key",
    async () => {
      const { box, open } = await wrappedScene();
      return [box, open()];
    },
  ],
];

describe.each(WAYS)("a secret box over %s", (_name, boxes) => {
  test("[보안] what it seals another process opens, and the sealed bytes do not hold the value", async () => {
    const [box, other] = await boxes();
    const fields = fieldsOf();
    const value = newValue();
    const sealed = await sealIn(box, fields, value);
    expect(sealed.ciphertext.includes(value)).toBe(false);
    expect((await openIn(other, fields, sealed)) === value).toBe(true);
  });

  test.each([
    ["id", { id: crypto.randomUUID() }],
    ["workspace", { workspaceId: crypto.randomUUID() }],
    ["owner", { ownerRef: `slack_app:${crypto.randomUUID()}` as const }],
    ["purpose", { purpose: "slack_signing_secret" }],
    ["version", { secretVersion: 2 }],
  ])("[보안] a value moved to another %s does not open", async (_, over) => {
    const [box] = await boxes();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    await expect(
      openIn(box, { ...fields, ...over } as SecretAadFields, sealed),
    ).rejects.toBeInstanceOf(SecretDecryptError);
  });

  test("[보안] a value of another installation does not open", async () => {
    const [box] = await boxes();
    const [stranger] = await boxes();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    await expect(openIn(stranger, fields, sealed)).rejects.toBeInstanceOf(
      SecretDecryptError,
    );
  });

  test("[보안] the key of one use is the same in every process and another for every other use", async () => {
    const [box, other] = await boxes();
    const turns = await box.useKey("turns");
    expect(turns.length).toBe(32);
    expect(turns.equals(await other.useKey("turns"))).toBe(true);
    expect(turns.equals(await other.useKey("grants"))).toBe(false);
  });

  test("an error of the work's own is thrown as it is", async () => {
    const [box] = await boxes();
    const failure = new Error("of the work");
    await expect(
      box.withKeysAtHand(async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
  });
});

describe("values under a key service's key", () => {
  test("[보안] each sealing has a key of its own, and the service is handed only 32-byte keys, never the value", async () => {
    const { wrapper, box } = await wrappedScene();
    const fields = fieldsOf();
    const values = [newValue(), newValue(), newValue()];
    const sealed = await box.withKeysAtHand(async (keys) =>
      values.map((value) => sealSecret(keys, fields, value)),
    );
    expect(new Set(sealed.map((each) => each.wrapped?.text)).size).toBe(3);
    const handed = wrapper.calls.map((call) => call.bytes as Buffer);
    expect(handed.map((bytes) => bytes.length)).toEqual([32, 32, 32]);
    expect(new Set(handed.map((bytes) => bytes.toString("hex"))).size).toBe(3);
    const said = JSON.stringify(wrapper.calls);
    expect(values.some((value) => said.includes(value))).toBe(false);
  });

  test("[보안] the service is told the workspace, purpose and owner id; an id a person typed goes as a digest", () => {
    const fields = fieldsOf({ ownerRef: "connection:our-secret-project" });
    const context = secretContext(fields);
    expect(Object.keys(context).sort()).toEqual([
      "owner",
      "purpose",
      "workspace",
    ]);
    expect(context.workspace).toBe(fields.workspaceId);
    expect(context.owner).toMatch(/^connection:sha256:[0-9a-f]{64}$/);
    const app = `slack_app:${crypto.randomUUID()}` as const;
    expect(secretContext(fieldsOf({ ownerRef: app })).owner).toBe(app);
  });

  test("[보안] a row that names another key's address is not opened, and that address is not asked", async () => {
    const { wrapper, box } = await wrappedScene();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    wrapper.calls.length = 0;
    const named = {
      ...sealed,
      wrapped: { text: sealed.wrapped?.text ?? "", key: fakeKeyWrapper().ref },
    };
    await expect(openIn(box, fields, named)).rejects.toBeInstanceOf(
      SecretDecryptError,
    );
    await expect(
      openIn(box, fields, { ...sealed, wrapped: null }),
    ).rejects.toBeInstanceOf(SecretDecryptError);
    expect(wrapper.calls).toEqual([]);
  });

  test("[보안] the key itself does not open a value a key service wrapped", async () => {
    const { box } = await wrappedScene();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "test");
    expect(() => openSecret(key, fields, sealed)).toThrow(SecretDecryptError);
  });

  test("the service is asked only between runs of the work, and the last run has every key", async () => {
    const { wrapper, box } = await wrappedScene();
    const fields = fieldsOf();
    const value = newValue();
    const sealed = await sealIn(box, fields, value);
    let running = false;
    let asked = 0;
    wrapper.onCall = async () => {
      asked += 1;
      expect(running).toBe(false);
    };
    const out = await box.withKeysAtHand(async (keys) => {
      running = true;
      try {
        await Bun.sleep(1);
        const opened = openSecret(keys, fields, sealed);
        await Bun.sleep(1);
        sealSecret(keys, fields, opened);
        return opened;
      } finally {
        running = false;
      }
    });
    expect(out === value).toBe(true);
    expect(asked).toBe(2);
  });

  test("past `need` nothing the work then opens or seals makes it run again", async () => {
    const { box } = await wrappedScene();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    let acted = 0;
    await box.withKeysAtHand(async (keys) => {
      const binding = {
        use: null,
        aad: Buffer.alloc(0),
        context: secretContext(fields),
      };
      keys.need({
        open: [{ binding, sealed }],
        seal: [binding.context, binding.context],
      });
      acted += 1;
      openSecret(keys, fields, sealed);
      sealSecret(keys, fields, "one");
      sealSecret(keys, fields, "two");
    });
    expect(acted).toBe(1);
  });

  test("work that swallowed the want of a key does not pass for done", async () => {
    const { box } = await wrappedScene();
    const fields = fieldsOf();
    const value = newValue();
    const sealed = await sealIn(box, fields, value);
    const read = await box.withKeysAtHand(async (keys) => {
      try {
        return openSecret(keys, fields, sealed);
      } catch {
        return null;
      }
    });
    expect(read === value).toBe(true);
  });

  test("many who open one value at once ask the service once", async () => {
    const { wrapper, box } = await wrappedScene();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    wrapper.calls.length = 0;
    wrapper.onCall = () => Bun.sleep(5);
    await Promise.all(
      Array.from({ length: 8 }, () => openIn(box, fields, sealed)),
    );
    expect(wrapper.calls.length).toBe(1);
  });
});

describe("how long an opened key is kept", () => {
  const MINUTE = 60_000;

  async function openedScene() {
    let at = Date.UTC(2026, 11, 27);
    const scene = await wrappedScene(() => at);
    const fields = fieldsOf();
    const value = newValue();
    const sealed = await sealIn(scene.box, fields, value);
    const opens = async () =>
      (await openIn(scene.box, fields, sealed)) === value;
    expect(await opens()).toBe(true);
    scene.wrapper.calls.length = 0;
    return {
      ...scene,
      opens,
      pass: (minutes: number) => {
        at += minutes * MINUTE;
      },
    };
  }

  test("for five minutes the service is not asked again, and then it is", async () => {
    const { wrapper, opens, pass } = await openedScene();
    pass(4.9);
    expect(await opens()).toBe(true);
    expect(wrapper.calls.length).toBe(0);
    pass(0.2);
    expect(await opens()).toBe(true);
    expect(wrapper.calls.length).toBe(1);
  });

  test.each(["no_answer", "no_credentials"] as const)(
    "%s: an opened value works for an hour from its last opening, then is an error, and is back with the service",
    async (reason) => {
      const { wrapper, box, opens, pass } = await openedScene();
      wrapper.failing = reason;
      pass(6);
      expect(await opens()).toBe(true);
      pass(53.9);
      expect(await opens()).toBe(true);
      pass(0.2);
      await expect(opens()).rejects.toMatchObject({ reason, retryable: true });
      expect((await box.trouble())?.reason).toBe(reason);
      wrapper.failing = null;
      expect(await opens()).toBe(true);
      expect(await box.trouble()).toBeNull();
    },
  );

  test("while it does not answer, one value asks again every half minute at most", async () => {
    const { wrapper, opens, pass } = await openedScene();
    wrapper.failing = "no_answer";
    pass(6);
    await opens();
    await opens();
    expect(wrapper.calls.length).toBe(1);
    pass(0.6);
    await opens();
    expect(wrapper.calls.length).toBe(2);
  });

  test("a value not opened before is an error at once, and so is a new one", async () => {
    const { wrapper, open, box } = await wrappedScene();
    const fields = fieldsOf();
    const sealed = await sealIn(box, fields, newValue());
    wrapper.failing = "no_answer";
    await expect(openIn(open(), fields, sealed)).rejects.toBeInstanceOf(
      KeyServiceError,
    );
    await expect(sealIn(box, fields, newValue())).rejects.toBeInstanceOf(
      KeyServiceError,
    );
  });

  test.each([
    "key_disabled",
    "key_missing",
    "no_permission",
    "refused",
  ] as const)(
    "[보안] %s: at the next check every opened value and the work key are dropped, whoever asked",
    async (reason) => {
      const { wrapper, box, opens, pass } = await openedScene();
      const other = fieldsOf();
      const later = await sealIn(box, other, newValue());
      await box.useKey("turns");
      pass(4);
      await openIn(box, other, later);
      wrapper.failing = reason;
      pass(1.1);
      // The first value and the work key are due; the other is not.
      await expect(opens()).rejects.toMatchObject({ reason, retryable: false });
      await expect(openIn(box, other, later)).rejects.toMatchObject({ reason });
      await expect(box.useKey("turns")).rejects.toMatchObject({ reason });
      expect((await box.trouble())?.reason).toBe(reason);
    },
  );

  test("asking for trouble goes to the service only when there was some, and then every time", async () => {
    const { wrapper, box, pass } = await openedScene();
    expect(await box.trouble()).toBeNull();
    expect(await box.trouble()).toBeNull();
    expect(wrapper.calls.length).toBe(1);
    wrapper.failing = "no_answer";
    pass(6);
    expect((await box.trouble())?.reason).toBe("no_answer");
    // Back at once: the half minute between two askings is not waited out.
    wrapper.failing = null;
    expect(await box.trouble()).toBeNull();
  });

  test("trouble with keeping new values alone is told until one can be kept", async () => {
    const { wrapper, box } = await openedScene();
    await box.useKey("turns");
    wrapper.failing = "no_permission";
    await expect(sealIn(box, fieldsOf(), newValue())).rejects.toBeInstanceOf(
      KeyServiceError,
    );
    expect((await box.trouble())?.reason).toBe("no_permission");
    wrapper.failing = null;
    expect(await box.trouble()).toBeNull();
  });
});

test.each([
  ["no_answer", true],
  ["no_credentials", true],
  ["key_disabled", false],
  ["key_missing", false],
  ["no_permission", false],
  ["refused", false],
] as const)("a start that meets %s waits for it: %p", (reason, waits) => {
  expect(isKeyServiceAway(new KeyServiceError(reason))).toBe(waits);
});

test("a start does not wait for an error of another kind", () => {
  expect(isKeyServiceAway(new SecretDecryptError())).toBe(false);
});

test("the message of a key service's error names no key", () => {
  for (const reason of [
    "no_answer",
    "no_credentials",
    "key_disabled",
    "key_missing",
    "no_permission",
    "refused",
  ] as const) {
    expect(new KeyServiceError(reason).message).not.toMatch(/arn:|key\//);
  }
});
