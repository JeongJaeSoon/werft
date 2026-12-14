import { describe, expect, test } from "bun:test";
import {
  imageRuntimeVersions,
  parseImageRuntime,
  restorableSchemesOf,
  resumesBuild,
} from "./image-runtime.ts";

const stamped = {
  cliVersion: "2.1.270",
  engine: "claude",
  sdkVersion: "0.3.270",
};

describe("parseImageRuntime", () => {
  test("reads what an image prints, its per-session profiles ignored", () => {
    expect(
      parseImageRuntime(
        JSON.stringify({ ...stamped, profileDigestScheme: 2, profiles: {} }),
      ),
    ).toEqual({ ...stamped, profileDigestScheme: 2 });
  });

  test("an image from before the scheme field hashed under scheme 1", () => {
    expect(parseImageRuntime(JSON.stringify(stamped))).toEqual({
      ...stamped,
      profileDigestScheme: 1,
    });
  });

  test("an image names the schemes it resumes; one that says nothing resumes only its own", () => {
    expect(
      parseImageRuntime(
        JSON.stringify({
          ...stamped,
          profileDigestScheme: 2,
          restorableSchemes: [1, 2, 2],
        }),
      ),
    ).toEqual({
      ...stamped,
      profileDigestScheme: 2,
      restorableSchemes: [1, 2],
    });
    expect(
      restorableSchemesOf(
        parseImageRuntime(
          JSON.stringify({ ...stamped, profileDigestScheme: 2 }),
        ),
      ),
    ).toEqual([2]);
  });

  test("refuses restorableSchemes that leave out the image's own scheme", () => {
    for (const restorableSchemes of [[1], [], "1", [0, 2], [1.5, 2]]) {
      expect(() =>
        parseImageRuntime(
          JSON.stringify({
            ...stamped,
            profileDigestScheme: 2,
            restorableSchemes,
          }),
        ),
      ).toThrow("restorableSchemes");
    }
  });

  test("reads the earlier builds a release found the image resumes", () => {
    const earlier = { sdkVersion: "0.3.260", cliVersion: "2.1.260" };
    expect(
      parseImageRuntime(
        JSON.stringify({ ...stamped, restorableRuntimes: [earlier, earlier] }),
      ),
    ).toEqual({
      ...stamped,
      profileDigestScheme: 1,
      restorableRuntimes: [earlier],
    });
    expect(
      parseImageRuntime(JSON.stringify({ ...stamped, restorableRuntimes: [] })),
    ).toEqual({ ...stamped, profileDigestScheme: 1 });
  });

  test("refuses restorableRuntimes that are not other builds", () => {
    for (const restorableRuntimes of [
      {},
      [{ sdkVersion: "0.3.260" }],
      [{ sdkVersion: "0.3.260", cliVersion: "" }],
      [{ sdkVersion: "0.3.260", cliVersion: "2.1.260", engine: "claude" }],
      [{ sdkVersion: stamped.sdkVersion, cliVersion: stamped.cliVersion }],
    ]) {
      expect(() =>
        parseImageRuntime(JSON.stringify({ ...stamped, restorableRuntimes })),
      ).toThrow("restorableRuntimes");
    }
  });

  test("an image resumes its own build and the earlier ones it names, of its engine", () => {
    const earlier = { sdkVersion: "0.3.260", cliVersion: "2.1.260" };
    const image = { ...stamped, restorableRuntimes: [earlier] };
    expect(resumesBuild(image, stamped)).toBe(true);
    expect(resumesBuild(image, { ...stamped, ...earlier })).toBe(true);
    expect(resumesBuild(stamped, { ...stamped, ...earlier })).toBe(false);
    expect(
      resumesBuild(image, { ...stamped, ...earlier, cliVersion: "2.1.261" }),
    ).toBe(false);
    expect(
      resumesBuild(image, { ...stamped, ...earlier, engine: "codex" }),
    ).toBe(false);
    // Directional: the earlier image says nothing of the later build.
    expect(resumesBuild({ ...stamped, ...earlier }, stamped)).toBe(false);
  });

  test("refuses anything that is not that shape", () => {
    for (const [text, problem] of [
      ["", "not JSON"],
      ["[]", "JSON object"],
      [JSON.stringify({ ...stamped, sdkVersion: "" }), "sdkVersion"],
      [JSON.stringify({ cliVersion: "2", engine: "claude" }), "sdkVersion"],
      [JSON.stringify({ ...stamped, profileDigestScheme: 0 }), "positive"],
      [JSON.stringify({ ...stamped, profileDigestScheme: "1" }), "positive"],
      [JSON.stringify({ ...stamped, sdk_version: "0.3.270" }), "sdk_version"],
    ] as const) {
      expect(() => parseImageRuntime(text)).toThrow(problem);
    }
  });

  test("a release may name either the SDK or the CLI version", () => {
    expect(
      imageRuntimeVersions({ ...stamped, profileDigestScheme: 1 }),
    ).toEqual(["0.3.270", "2.1.270"]);
  });
});
