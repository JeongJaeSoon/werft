#!/usr/bin/env bash
# The SPDX SBOM of one pushed app image, on a runner of its architecture:
# `image-sbom.sh <app>-<arch> <image ref> <out dir>` writes
# <out dir>/<app>-<arch>.spdx.json for images.yml to attest.
#
# Syft from a release binary pinned by version and checksum, as image-scan.sh
# pins Grype. Every package, without the files each one owns: those took the
# v0.6.14 worker's SBOM from 2 MB to 8.5 MB (same 619 packages), and an
# attestation takes at most 16 MB.
set -euo pipefail

app="$1"
image="$2"
out="$3"

SYFT_VERSION=1.57.2

case "$(uname -m)" in
  x86_64)
    SYFT_ARCH=amd64
    SYFT_ASSET=756262255
    SYFT_SHA256=ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b
    ;;
  aarch64)
    SYFT_ARCH=arm64
    SYFT_ASSET=756262248
    SYFT_SHA256=8efe605309c98798e1ee0cffdcf8c05ca26819b4cd44c0b03650f1e963e9bdb6
    ;;
  *)
    echo "::error::no syft pinned for $(uname -m)"
    exit 1
    ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Browser release URLs can persistently return an error document. The API
# serves the same archive through an independent path; verify the pin again.
if ! curl -fsSL --connect-timeout 10 --max-time 120 -o "${work}/syft.tar.gz" \
  "https://github.com/anchore/syft/releases/download/v${SYFT_VERSION}/syft_${SYFT_VERSION}_linux_${SYFT_ARCH}.tar.gz" \
  || ! (cd "$work" && echo "${SYFT_SHA256}  syft.tar.gz" | sha256sum -c -); then
  echo "using official Syft asset API after browser download failed"
  curl -fsSL --retry 2 --retry-delay 5 --retry-all-errors \
    --connect-timeout 10 --max-time 120 -H 'Accept: application/octet-stream' \
    -o "${work}/syft.tar.gz" \
    "https://api.github.com/repos/anchore/syft/releases/assets/${SYFT_ASSET}"
fi
(cd "$work" && echo "${SYFT_SHA256}  syft.tar.gz" | sha256sum -c - && tar -xzf syft.tar.gz syft)

mkdir -p "$out"
SYFT_CHECK_FOR_APP_UPDATE=false SYFT_FILE_METADATA_SELECTION=none \
  SYFT_RELATIONSHIPS_PACKAGE_FILE_OWNERSHIP=false \
  "${work}/syft" scan "docker:${image}" -o "spdx-json=${out}/${app}.spdx.json"
echo "${app}: $(jq '.packages | length' "${out}/${app}.spdx.json") packages, $(wc -c <"${out}/${app}.spdx.json") bytes"
