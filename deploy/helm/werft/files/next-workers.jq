# The images.workers values of the next upgrade, from the deployed release's
# values and a packaged release's worker images:
#
#   jq -n -f next-workers.jq --arg phase final|control \
#     --slurpfile deployed <helm get values --all --revision <deployed> -o json> \
#     --slurpfile release <files/release-images.json of the target chart> \
#     --argjson known '{"sha256:…": {"runtime": {…}, "releasedAt": "…"}}'
#
# control  the deployed worker images as they are, with egressProxy, for the
#          upgrade that replaces the control plane first: a list, or for a
#          single-image install images.worker and images.workerPrevious with
#          images.workers: [], which the packaged chart's list would replace.
# final    the target's images added to the deployed ones (a list, or for a
#          single-image install images.worker and images.workerPrevious),
#          each engine's newest first, at most two unretracted per engine.
#          A deployed image without runtime takes it from $known by digest,
#          and so does every releasedAt of a single-image install. A
#          deployed image the trim drops is the upgrade check's to judge.
#
# A list clears images.worker and images.workerPrevious, which the chart
# refuses beside it and an installation's values may still set.
#
# Both phases leave out every image whose runtime says engine codex, retracted
# or not, each named on stderr: no control host installs that engine, and api
# and scheduler refuse to start beside its image. A deployed Codex
# images.worker stops the program instead, and so does the control phase of a
# list with nothing else in it. The upgrade check judges the sessions of an
# engine the target no longer lists.

def fail($message): error("next-workers: " + $message);

# Milliseconds since the epoch of an RFC 3339 time with seconds, as the chart
# and the readers accept it.
def epoch_ms:
  . as $text
  | (capture("^(?<day>[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})(\\.(?<fraction>[0-9]{1,3}))?(?<zone>Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$")
     // fail("releasedAt \($text | tojson) is not an RFC 3339 time, e.g. \"2026-11-10T00:00:00Z\""))
  | ((.day + "Z") | fromdateiso8601) as $seconds
  | if ($seconds | todateiso8601) != .day + "Z" then fail("releasedAt \($text) is not a day that exists") else . end
  | (((.fraction // "") + "000")[0:3] | tonumber) as $fraction
  | (if .zone == "Z" then 0
     else (if .zone[0:1] == "+" then 1 else -1 end) * ((.zone[1:3] | tonumber) * 3600 + (.zone[4:6] | tonumber) * 60)
     end) as $offset
  | ($seconds - $offset) * 1000 + $fraction;

def cleared: {worker: {digest: "", runtime: null}, workerPrevious: {digest: "", runtime: null}};

# An image's runtime as the values give it, else as $known gives it by digest.
def resolved: ($known[.digest // ""] // {}) * (if (.runtime // {}) == {} then del(.runtime) else . end);

def codex: type == "object" and (resolved | (.runtime | type) == "object" and .runtime.engine == "codex");

# One digest under the codex engine and another runtime is a wrong record
# whichever side goes, so both phases look before leaving Codex images out.
def same_digest_check($images):
  ($images | map(select(codex) | .digest)) as $codexDigests
  | ($images | map(select((codex | not) and (.digest as $digest | any($codexDigests[]; . == $digest)))) | first | .digest) as $mixed
  | if $mixed != null then fail("\($mixed) is listed with the codex engine and with another runtime") else . end;

# The deployed images and the release's, for that look.
def all_images($images; $listed):
  (if $listed then $images.workers else [$images.worker, $images.workerPrevious] end
   | map(select(type == "object" and (.digest // "") != "")))
  + ($release[0] | if type == "array" then map(select(type == "object")) else [] end);

def without_codex($where):
  map(if codex
      then ("next-workers: left out \($where) \(.repository)@\(.digest): it runs the codex engine, which no control host installs any more\n" | stderr | empty)
      else . end);

def codex_worker:
  fail("images.worker \(.repository)@\(.digest) runs the codex engine, which no control host installs any more: deploy the target release's Claude image instead, as the single-image procedure takes it from files/release-images.json");

def entry($where):
  if (.digest | type) != "string" or (.digest | test("^sha256:[0-9a-f]{64}$") | not) then fail("\($where) has digest \(.digest | tojson)")
  elif (.runtime | type) != "object" or (.runtime.engine | type) != "string" then fail("\($where) \(.digest) has no runtime: set it from the release manifest (workerRuntime) in $known")
  elif (.releasedAt | type) != "string" then fail("\($where) \(.digest) has no releasedAt: set it in $known (its commit's committer time)")
  else {repository, digest, runtime, releasedAt} + (if .retracted == true then {retracted: true} else {} end) + {ms: (.releasedAt | epoch_ms)}
  end;

($deployed[0].images // fail("the deployed values have no images")) as $images
| (($images.workers // []) | length > 0) as $listed
| same_digest_check(all_images($images; $listed))
| if $phase == "control" then
    if $listed then
      ($images.workers | without_codex("deployed image")) as $kept
      | if $kept == [] then fail("every deployed image runs the codex engine, which no control host installs any more: skip the control phase and upgrade with the final phase, which lists the target release's images") else . end
      | {images: (cleared + {workers: $kept, egressProxy: $images.egressProxy})}
    elif $images.worker | codex then $images.worker | codex_worker
    # No runtime is null: Helm merges a {} of a later values file into the
    # runtime an installation's own values file may still set.
    else {images: {
      workers: [],
      worker: ($images.worker | {repository, digest, runtime: (if (.runtime // {}) == {} then null else .runtime end)}),
      workerPrevious: ($images.workerPrevious
        | if codex then ([.] | without_codex("deployed image")) as $_ | {repository, digest: "", runtime: null}
          else {repository, digest: (.digest // ""), runtime: (if (.runtime // {}) == {} then null else .runtime end)}
          end),
      egressProxy: $images.egressProxy}}
    end
  elif $phase != "final" then fail("phase must be control or final, not \($phase | tojson)")
  else
    (if $listed then $images.workers
     # A single-image install's releasedAt is the chart default, which names
     # the packaged digest whatever digest the install set: only $known counts.
     else [$images.worker, $images.workerPrevious | select((.digest // "") != "")]
       | map(del(.releasedAt) | if (.runtime // {}) == {} then del(.runtime) else . end)
     end
     | map(($known[.digest] // {}) * .)) as $deployedImages
    | if ($listed | not) and ($images.worker | codex) then $images.worker | codex_worker else . end
    # Left out before entry: an image going away needs no releasedAt.
    | ($deployedImages | without_codex("deployed image") | map(entry("deployed image"))) as $old
    | ($release[0] | if type != "array" or length == 0 then fail("the release images are not a list of entries") else . end) as $releaseImages
    | ($releaseImages
       | map(del(.retracted)) | without_codex("release image") | map(entry("release image"))
       | if . == [] then fail("the release images list no image of an engine a control host installs") else . end) as $new
    | ($old + $new | group_by(.digest) | map(select(length > 1 and (map(.repository) | unique | length) > 1)) | .[0][0].digest) as $moved
    | if $moved != null then fail("\($moved) is listed under two repositories") else . end
    | ($old | group_by(.digest) | map(select(length > 1)) | .[0][0].digest) as $twice
    | if $twice != null then fail("the deployed images list \($twice) twice") else . end
    | ($new | map(. as $image
        | ($old | map(select(.digest == $image.digest)) | first) as $same
        | if $same == null then
            ($old | map(select(.runtime.engine == $image.runtime.engine) | .ms) | max) as $newest
            | if $newest != null and $image.ms <= $newest then
                fail("\($image.digest) (\($image.runtime.engine), \($image.releasedAt)) is not newer than every deployed \($image.runtime.engine) image: an older release cannot go in front")
              else $image end
          elif $same.runtime != $image.runtime then fail("\($image.digest) is deployed with another runtime")
          elif $same.ms != $image.ms then fail("\($image.digest) is deployed with releasedAt \($same.releasedAt), not \($image.releasedAt)")
          else empty
          end)) as $added
    | {images: (cleared + {workers: (
        $old + $added
        | group_by(.runtime.engine)
        | map(
            sort_by(-.ms) as $sorted
            | ($sorted | [range(1; length) as $i | select($sorted[$i].ms == $sorted[$i - 1].ms) | $sorted[$i].digest] | first) as $tie
            | if $tie != null then fail("\($tie) has the releasedAt of the \($sorted[0].runtime.engine) image above it") else . end
            | ($sorted | map(select(.retracted != true)) | .[0:2]) as $kept
            | ($kept | last | .ms) as $oldest
            | $sorted
            | map(select(
                if .retracted == true then $oldest == null or .ms > $oldest
                else (.digest as $digest | $kept | any(.digest == $digest))
                end)))
        | add
        | map(del(.ms)))})}
  end
