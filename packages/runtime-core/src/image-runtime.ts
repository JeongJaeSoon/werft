import {
  namesBuild,
  type RestorableRuntime,
  type RuntimeFingerprint,
} from "./checkpoint-manifest.ts";

/**
 * What a worker image stamps its checkpoints with, apart from the profile
 * digest it computes per claim, and which way of computing that digest its
 * code follows. Two images with the same engine build can hash one profile
 * differently; only the same `profileDigestScheme` says they do not.
 */
export type ImageRuntime = Omit<RuntimeFingerprint, "profileSha256"> & {
  readonly profileDigestScheme: number;
  /**
   * The schemes whose checkpoints the image can still resume: it computes
   * their digests for a restore's candidates. Absent on an image that says
   * nothing, which resumes only its own scheme. The scheme it stamps new
   * checkpoints with is always among them.
   */
  readonly restorableSchemes?: readonly number[];
  /**
   * Earlier SDK and CLI builds of its engine whose checkpoints the image
   * resumes. Not what the image prints: the release adds each build its
   * resume test passed to the runtime it records. Absent: only its own.
   */
  readonly restorableRuntimes?: readonly RestorableRuntime[];
};

/** The schemes an image resumes checkpoints of, its own included. */
export function restorableSchemesOf(runtime: ImageRuntime): readonly number[] {
  return runtime.restorableSchemes ?? [runtime.profileDigestScheme];
}

/**
 * Whether an image resumes a transcript the `sealed` engine build wrote: its
 * own build, or an earlier one of the same engine it names.
 */
export function resumesBuild(
  image: Pick<
    ImageRuntime,
    "engine" | "sdkVersion" | "cliVersion" | "restorableRuntimes"
  >,
  sealed: Pick<RuntimeFingerprint, "engine" | "sdkVersion" | "cliVersion">,
): boolean {
  return (
    image.engine === sealed.engine &&
    ((image.sdkVersion === sealed.sdkVersion &&
      image.cliVersion === sealed.cliVersion) ||
      namesBuild(image.restorableRuntimes ?? [], sealed))
  );
}

function restorableRuntimesOf(
  value: unknown,
  own: RestorableRuntime,
): RestorableRuntime[] {
  const fail = () =>
    new Error(
      "image runtime restorableRuntimes must be {sdkVersion, cliVersion} builds other than its own",
    );
  if (!Array.isArray(value)) throw fail();
  const builds: RestorableRuntime[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw fail();
    }
    const { sdkVersion, cliVersion, ...rest } = entry as Record<
      string,
      unknown
    >;
    if (
      Object.keys(rest).length > 0 ||
      typeof sdkVersion !== "string" ||
      sdkVersion === "" ||
      typeof cliVersion !== "string" ||
      cliVersion === "" ||
      namesBuild([own], { sdkVersion, cliVersion })
    ) {
      throw fail();
    }
    if (!namesBuild(builds, { sdkVersion, cliVersion })) {
      builds.push({ sdkVersion, cliVersion });
    }
  }
  return builds;
}

/**
 * The scheme of an image that does not name one: every image from before
 * the field hashed profiles the one way there was.
 */
export const FIRST_PROFILE_DIGEST_SCHEME = 1;

/**
 * `RuntimeModule.imageFingerprint()` as an image prints it (the
 * `image-runtime.ts` output, whose `profiles` map is ignored). Throws on
 * anything else, so a mistyped setting stops the process that reads it.
 */
export function parseImageRuntime(text: string): ImageRuntime {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error("image runtime is not JSON", { cause: error });
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("image runtime must be a JSON object");
  }
  const {
    cliVersion,
    engine,
    profileDigestScheme = FIRST_PROFILE_DIGEST_SCHEME,
    profiles: _profiles,
    restorableRuntimes,
    restorableSchemes,
    sdkVersion,
    ...rest
  } = value as Record<string, unknown>;
  const unknown = Object.keys(rest);
  if (unknown.length > 0) {
    throw new Error(
      `image runtime has unknown field(s): ${unknown.join(", ")}`,
    );
  }
  for (const [field, found] of Object.entries({
    cliVersion,
    engine,
    sdkVersion,
  })) {
    if (typeof found !== "string" || found === "") {
      throw new Error(`image runtime ${field} must be a non-empty string`);
    }
  }
  if (
    typeof profileDigestScheme !== "number" ||
    !Number.isInteger(profileDigestScheme) ||
    profileDigestScheme < FIRST_PROFILE_DIGEST_SCHEME
  ) {
    throw new Error(
      "image runtime profileDigestScheme must be a positive integer",
    );
  }
  if (
    restorableSchemes !== undefined &&
    (!Array.isArray(restorableSchemes) ||
      !restorableSchemes.every(
        (scheme) =>
          typeof scheme === "number" &&
          Number.isInteger(scheme) &&
          scheme >= FIRST_PROFILE_DIGEST_SCHEME,
      ) ||
      !restorableSchemes.includes(profileDigestScheme))
  ) {
    throw new Error(
      "image runtime restorableSchemes must be positive integers that include profileDigestScheme",
    );
  }
  const builds =
    restorableRuntimes === undefined
      ? []
      : restorableRuntimesOf(restorableRuntimes, {
          sdkVersion: sdkVersion as string,
          cliVersion: cliVersion as string,
        });
  return {
    cliVersion: cliVersion as string,
    engine: engine as string,
    profileDigestScheme,
    ...(builds.length === 0 ? {} : { restorableRuntimes: builds }),
    ...(restorableSchemes === undefined
      ? {}
      : { restorableSchemes: [...new Set(restorableSchemes as number[])] }),
    sdkVersion: sdkVersion as string,
  };
}

/** The versions a release's runtime version may name to run on this image. */
export function imageRuntimeVersions(runtime: ImageRuntime): string[] {
  return [runtime.sdkVersion, runtime.cliVersion];
}
