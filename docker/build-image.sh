#!/usr/bin/env bash
# Build the prebaked React Native + Android SDK image for the container-schema
# runner label `rn-android-ctr`, and — with PUSH=1 — publish it to the forge's
# own container registry, where the label pins it by digest.
#
# PODMAN, ROOTLESS. The image lands in the caller's own store and the runner
# creates job containers from it over the rootless podman socket. No root, no
# Docker daemon, no /var/run/docker.sock compatibility symlink: the runner is a
# Docker-API *client*, and it speaks to podman's native socket.
#
# The DEFAULT tag carries a `localhost/` prefix deliberately: a bare
# `rn-android:latest` resolves to docker.io, and `localhost/` is how podman is
# told to use the image in its own store. That default builds only — an image
# nothing can pull is an artifact of one machine. Naming a registry in
# IMAGE_TAG is what makes it addressable, and PUSH=1 is what publishes it.
#
# The only thing this script takes from the machine is an archive of the
# `mobile/` tree plus the pinned reference submodule, which the image needs to
# warm its own pnpm store and Gradle cache. Every toolchain is built inside the
# image from an upstream release (see the Dockerfile), so a builder needs
# podman and network — not a JDK, an Android SDK, Node, pnpm, or a warm
# pnpm/Gradle cache.
#
# Override via env:
#   IMAGE_TAG  PROXY  PUSH  REGISTRY_SCHEME  IMAGE_VERSION  IMAGE_REVISION  BUILD_NETWORK
#   NODE_VERSION  PNPM_VERSION  CMDLINE_TOOLS_URL  ANDROID_PLATFORM
#   ANDROID_PLATFORM_LEGACY  ANDROID_BUILD_TOOLS  ANDROID_BUILD_TOOLS_LEGACY
#   ANDROID_NDK  ANDROID_CMAKE
#
# PUBLISHING. The registry is never named in this repository — the label's
# image reference lives in the runner's own configuration, and the leak rules
# here reject internal addresses — so a publisher supplies it in IMAGE_TAG and
# logs in first:
#
#   podman login <registry> -u <user>              # a token, not the password
#   PROXY=<http://host:port> PUSH=1 \
#     IMAGE_TAG=<registry>/<owner>/rn-android:<version> \
#     bash docker/build-image.sh
#
# The tag IS the image's version in the default flow (`<...>:<version>`), and
# `IMAGE_VERSION` overrides it for a build that must carry a fixed build name.
# The build name is what CI asserts against `gates_manifest.json`
# `ci.image_tag`, so a published image whose version is not the pinned one
# fails every job on its first step — this script refuses that push instead.
#
# Use a NEW TAG for each publish. The registry keeps the blobs of a manifest
# that a later push under the same tag replaced, and a distinct package version
# is the only handle the API offers for retiring an image that is no longer
# pinned.
#
# The digest that matters is the one the REGISTRY serves, and it is what this
# script prints last: see the note at the push for why podman's own record of
# that digest is a different value.
#
# The build runs its RUN steps in a container whose /dev/shm defaults to 64 MB,
# which is where the JVM's shared-memory files live: too small and the Gradle
# daemon dies with "Gradle build daemon disappeared unexpectedly" after minutes
# of work. The 1 GB below is the same allowance the job containers get, so a
# warmup that fits here also fits a job.
#
# PROXY is the egress the build uses (base-image pull, apt, Node/Google/npm
# downloads, Gradle). It has no default on purpose: an address baked into an
# image is how a moved egress becomes a silent "repository disabled" compile
# with no error anywhere. Pass it per build; omit it when the builder has
# direct egress (that path also disables podman's inherited HTTP_PROXY
# injection, so a host variable can never leak a dead route into the build).
#
# A proxy on the builder's own loopback is the common case (a desktop proxy at
# 127.0.0.1:7890) and it cannot work from podman's default build network, where
# 127.0.0.1 is the build container itself. That exact form therefore switches
# the build container to the host network namespace, which is what makes
# `PROXY=http://127.0.0.1:7890` work on a rootless host.
#
# BUILD_NETWORK names the network the RUN steps use when that default is the
# problem in another way: podman's rootless build network is slirp4netns, and
# an HTTPS host can crawl through it (measured here: the 138 MB Gradle
# distribution at ~16 KB/s, against ~3 MB/s from the host stack). Host
# networking is the same trade the proxy path already makes, and it is a
# requirement on some builders rather than a preference. Unset = podman's
# default; `BUILD_NETWORK=host` runs the build in the host's network namespace.
#
# On a memory-tight host, run the build in a capped scope — the in-image Gradle
# daemon asks for -Xmx2G and the Kotlin daemon for another 2G, so an unbounded
# build on a 15 GB machine is how the whole box goes down:
#   systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=2G \
#     env PROXY=http://<host>:<port> bash docker/build-image.sh
set -euo pipefail
cd "$(dirname "$0")"

REPO_ROOT=$(git rev-parse --show-toplevel)

IMAGE_TAG=${IMAGE_TAG:-localhost/rn-android:latest}
PROXY=${PROXY:-}
BUILD_NETWORK=${BUILD_NETWORK:-}
# The build name the repository pins (gates_manifest.json `ci.image_tag`). A
# local `:latest` build carries it too: the recipe and its toolchain produce
# one build, and the workflows compare this string with the manifest before a
# gate runs. Bumping the recipe means bumping this string and the manifest in
# the same change.
IMAGE_VERSION=${IMAGE_VERSION:-rn0.88-expo58-jdk17-android37}
NODE_VERSION=${NODE_VERSION:-24.22.3}
PNPM_VERSION=${PNPM_VERSION:-11.20.0}
CMDLINE_TOOLS_URL=${CMDLINE_TOOLS_URL:-https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip}
# API 37 is a versioned platform (`android-37.0`); `platforms;android-37` does
# not exist in Google's repository and AGP 9.2.1 hashes compileSdk 37 to
# android-37.0. See the Dockerfile.
ANDROID_PLATFORM=${ANDROID_PLATFORM:-android-37.0}
ANDROID_PLATFORM_LEGACY=${ANDROID_PLATFORM_LEGACY:-android-36}
ANDROID_BUILD_TOOLS=${ANDROID_BUILD_TOOLS:-37.0.0}
ANDROID_BUILD_TOOLS_LEGACY=${ANDROID_BUILD_TOOLS_LEGACY:-36.0.0}
ANDROID_NDK=${ANDROID_NDK:-27.1.12297006}
ANDROID_CMAKE=${ANDROID_CMAKE:-3.30.5}
BASE_IMAGE=${BASE_IMAGE:-docker.io/library/ubuntu:24.04}

# The revision is the commit whose sources it was built from. The source label
# is empty unless a publisher sets it. Reading it from this checkout's remote
# would be convenient and wrong: this script cannot tell a public remote from an
# internal one, and an internal address baked into an image travels with that
# image to every registry it is later pushed to.
IMAGE_REVISION=${IMAGE_REVISION:-$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)}
IMAGE_SOURCE=${IMAGE_SOURCE:-}
# The internal forge serves its registry over plain HTTP behind the LAN; a
# builder whose registry speaks TLS sets REGISTRY_SCHEME=https.
REGISTRY_SCHEME=${REGISTRY_SCHEME:-http}

# ── stage the build context ────────────────────────────────────────────────
# The podman build reads a named context (`--build-context repo=`) rather than
# the repository root: the image needs `mobile/` and the pinned reference
# submodule, and nothing else in the tree should travel into a build layer.
#
# A committed `mobile/` comes from `git archive` (committed bytes only). Before
# the cutover lands, `mobile/` is still untracked, so the same tree is tarred
# from the working tree with the build products excluded — the archive is a
# build input, not a content-addressed publish, and a builder should not have
# to commit to warm an image.
WARMUP=$(mktemp -d /tmp/rn-image-repo.XXXXXX)
trap 'rm -rf "$WARMUP"' EXIT
mkdir -p "$WARMUP/reference"

if git -C "$REPO_ROOT" cat-file -e "HEAD:mobile/package.json" 2>/dev/null; then
  git -C "$REPO_ROOT" archive HEAD mobile | tar -x -C "$WARMUP"
  echo "mobile  : committed tree at $(git -C "$REPO_ROOT" rev-parse --short HEAD)"
else
  tar -C "$REPO_ROOT" -cf - \
    --exclude='mobile/node_modules' \
    --exclude='mobile/android' \
    --exclude='mobile/ios' \
    --exclude='mobile/.dsh-upstream' \
    --exclude='mobile/.expo' \
    --exclude='mobile/dist' \
    --exclude='mobile/coverage' \
    --exclude='mobile/*.tsbuildinfo' \
    mobile | tar -x -C "$WARMUP"
  echo "mobile  : working tree (untracked; build products excluded)"
fi
[ -f "$WARMUP/mobile/package.json" ] || { echo "staged context has no mobile/package.json" >&2; exit 1; }

# The reference submodule is the upstream source `prepare_upstream.mjs`
# compiles; a gitlink cannot be archived, so it is copied from the checkout.
[ -f "$REPO_ROOT/reference/deepseek-harness/package.json" ] \
  || { echo "reference/deepseek-harness is not checked out — init the submodule first" >&2; exit 1; }
tar -C "$REPO_ROOT/reference" -cf - --exclude='deepseek-harness/.git' deepseek-harness \
  | tar -x -C "$WARMUP/reference"

PROXY_HOST= PROXY_PORT= BUILD_ARGS=() NET_ARGS=()
if [ -n "$BUILD_NETWORK" ]; then
  NET_ARGS+=(--network="$BUILD_NETWORK")
fi
if [ -n "$PROXY" ]; then
  authority=${PROXY#*://}
  PROXY_HOST=${authority%%:*}
  PROXY_PORT=${authority##*:}
  [ "$PROXY_PORT" != "$authority" ] || { echo "PROXY needs an explicit port: $PROXY" >&2; exit 1; }
  # Both the registry pull and the RUN steps take their route from the client
  # environment, so one variable drives both.
  export HTTP_PROXY="$PROXY" HTTPS_PROXY="$PROXY" http_proxy="$PROXY" https_proxy="$PROXY"
  export NO_PROXY=localhost,127.0.0.1,::1 no_proxy=localhost,127.0.0.1,::1
  BUILD_ARGS+=(
    --build-arg "http_proxy=$PROXY" --build-arg "https_proxy=$PROXY"
    --build-arg "no_proxy=localhost,127.0.0.1,::1"
    --build-arg "proxy_host=$PROXY_HOST" --build-arg "proxy_port=$PROXY_PORT"
  )
  case "$PROXY" in
    *//127.0.0.1:*|*//localhost:*|*//\[::1\]:*)
      # The builder's own loopback is not reachable from podman's default
      # build network; see the header.
      case " ${NET_ARGS[*]:-} " in
        *" --network="*) ;;
        *) NET_ARGS+=(--network=host) ;;
      esac
      ;;
  esac
else
  # No PROXY means the builder has direct egress. Inherited podman proxy
  # injection would still hand the host's HTTP_PROXY to every RUN step, so it
  # is turned off rather than left to a variable that says nothing about the
  # build's real route.
  NET_ARGS+=(--http-proxy=false)
fi

if command -v python3 >/dev/null 2>&1 && [ -f "$REPO_ROOT/scripts/gates_manifest.json" ]; then
  PINNED=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("ci",{}).get("image_tag",""))' \
    "$REPO_ROOT/scripts/gates_manifest.json" 2>/dev/null || true)
  if [ -n "$PINNED" ] && [ "$PINNED" != "$IMAGE_VERSION" ]; then
    if [ "${PUSH:-0}" = "1" ]; then
      echo "refusing to publish: image build '$IMAGE_VERSION' is not the build the repository pins ('$PINNED')" >&2
      echo "bump ci.image_tag and IMAGE_VERSION together, or pass IMAGE_VERSION=$PINNED" >&2
      exit 1
    fi
    echo "warning : repository pins image build '$PINNED'; this local build carries '$IMAGE_VERSION'"
  fi
fi

echo "repo    : $(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown) (mobile/ tree)"
echo "node    : $NODE_VERSION (upstream release tarball), pnpm $PNPM_VERSION (npm)"
echo "android : platforms $ANDROID_PLATFORM + $ANDROID_PLATFORM_LEGACY, build-tools $ANDROID_BUILD_TOOLS + $ANDROID_BUILD_TOOLS_LEGACY"
echo "native  : NDK $ANDROID_NDK, CMake $ANDROID_CMAKE (+ 3.22.1 for the native modules, Google command-line tools)"
echo "jdk     : openjdk-17 from the base image's distribution"
echo "proxy   : ${PROXY:-none — the build reaches the network directly}"
echo "network : ${BUILD_NETWORK:-podman default (slirp4netns)}"
echo "tag     : $IMAGE_TAG"
echo "version : $IMAGE_VERSION (baked as DSH_CI_IMAGE_VERSION, asserted by CI)"
echo "builder : $(podman --version)  rootless=$(podman info --format '{{.Host.Security.Rootless}}')"

# The build runs its RUN steps in a container whose /dev/shm defaults to 64 MB
# and whose file-descriptor limit defaults to 1024. Both are too small for a
# Gradle build: the JVM's shared-memory files die without room, and javac hits
# "Too many open files" opening classpath jars, which surfaces as a bogus
# "cannot find symbol" cascade. The allowances below match what the job
# containers get, so a warmup that fits here also fits a job.
podman build \
  --shm-size=1g \
  --ulimit nofile=65536:65536 \
  --build-context repo="$WARMUP" \
  --build-arg "BASE=$BASE_IMAGE" \
  --build-arg "NODE_VERSION=$NODE_VERSION" \
  --build-arg "PNPM_VERSION=$PNPM_VERSION" \
  --build-arg "CMDLINE_TOOLS_URL=$CMDLINE_TOOLS_URL" \
  --build-arg "ANDROID_PLATFORM=$ANDROID_PLATFORM" \
  --build-arg "ANDROID_PLATFORM_LEGACY=$ANDROID_PLATFORM_LEGACY" \
  --build-arg "ANDROID_BUILD_TOOLS=$ANDROID_BUILD_TOOLS" \
  --build-arg "ANDROID_BUILD_TOOLS_LEGACY=$ANDROID_BUILD_TOOLS_LEGACY" \
  --build-arg "ANDROID_NDK=$ANDROID_NDK" \
  --build-arg "ANDROID_CMAKE=$ANDROID_CMAKE" \
  --build-arg "IMAGE_VERSION=$IMAGE_VERSION" \
  --build-arg "IMAGE_REVISION=$IMAGE_REVISION" \
  --build-arg "IMAGE_SOURCE=$IMAGE_SOURCE" \
  --build-arg "proxy_host=$PROXY_HOST" \
  --build-arg "proxy_port=$PROXY_PORT" \
  "${BUILD_ARGS[@]}" \
  "${NET_ARGS[@]}" \
  -f rn-android.Dockerfile \
  -t "$IMAGE_TAG" \
  .

podman image inspect "$IMAGE_TAG" --format "built: {{.Id}} size: {{.Size}} bytes"

if [ "${PUSH:-0}" != "1" ]; then
  echo "pushed  : no — PUSH=1 publishes it and prints the digest to pin"
  exit 0
fi

podman push "$IMAGE_TAG"

# The digest a label pins is the one the REGISTRY serves, and that is not the
# one podman records for itself. The push hands the registry a docker-schema2
# manifest; the registry stores it as an OCI one, and re-serialising a manifest
# changes its bytes, so its digest changes with them. A pin copied from
# `podman image inspect .RepoDigests` right after a push therefore names a
# digest no registry resolves, and the failure lands on the runner — as a job
# that cannot pull its image — rather than here. Asking the registry for the
# manifest is what makes the printed pin true.
registry=${IMAGE_TAG%%/*}
repository=${IMAGE_TAG#*/}
repository=${repository%%:*}
tag=${IMAGE_TAG##*:}
token=$(curl -fsS \
  "${REGISTRY_SCHEME}://${registry}/v2/token?service=container_registry&scope=repository:${repository}:pull" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin).get("token", ""))')
digest=$(curl -fsSI \
  -H "Authorization: Bearer ${token}" \
  -H 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
  "${REGISTRY_SCHEME}://${registry}/v2/${repository}/manifests/${tag}" \
  | tr -d '\r' | awk 'tolower($1) == "docker-content-digest:" { print $2 }')
[ -n "$digest" ] || { echo "pushed, but the registry reported no manifest digest" >&2; exit 1; }

echo "digest  : ${digest}"
echo "label   : <name>:docker://${registry}/${repository}@${digest}"
