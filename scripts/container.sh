#!/usr/bin/env bash
# Run anything in the CI toolchain image — this repository's local toolchain.
#
# No JDK, Node, Android SDK, pnpm store or Gradle cache is installed on the
# machine. The toolchain lives in the image CI also uses
# (docker/rn-android.Dockerfile), and this script is how a workstation reaches
# it. That is the point: the gates and your keyboard run the same toolchain by
# construction instead of by agreement.
#
#   scripts/container.sh pnpm --dir mobile install --frozen-lockfile
#   scripts/container.sh pnpm --dir mobile run test
#   scripts/container.sh pnpm --dir mobile run lint
#   scripts/container.sh python3 scripts/verify_all.py code
#   scripts/container.sh pnpm --dir mobile exec expo prebuild --platform android --clean
#   scripts/container.sh bash -lc 'cd mobile/android && ./gradlew :app:compileDebugKotlin'
#
# The repository is mounted at its own path, so relative paths and the
# reference submodule resolve exactly as they do outside, and the working
# directory follows you while you are inside it. Dependencies come from the
# image: a package the image does not carry downloads per run until the image
# is rebuilt (docker/build-image.sh), because nothing is written to the host.
#
# Files you create keep your ownership — rootless podman maps the container's
# root to the invoking user.
#
# Egress: export HTTP_PROXY / HTTPS_PROXY / NO_PROXY before calling when this
# host needs a proxy. They are passed through, except that a proxy on the host's
# own loopback is rewritten — see the block below.
#
# Build inputs (DSH_BASE_URL, DSH_APP_VERSION, DSH_TELEMETRY_ENABLED, the
# DSH_KEYSTORE_* release-signing pair, and the debug instrumentation hooks) are
# forwarded from your environment when set, so a release build can be rehearsed
# with exactly the variables the workflow exports:
#
#   DSH_APP_VERSION=0.4.0 DSH_BUILD_NUMBER=401 DSH_TELEMETRY_ENABLED=false \
#     DSH_KEYSTORE_FILE=/tmp/k.jks DSH_KEYSTORE_PASSWORD=… DSH_KEY_ALIAS=… \
#     DSH_KEY_PASSWORD=… scripts/container.sh bash -lc 'cd mobile/android && ./gradlew assembleRelease'
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
IMAGE="${DSH_CI_IMAGE:-localhost/rn-android:latest}"

if [ "$#" -eq 0 ]; then
  echo "usage: $(basename "$0") <command> [args...]" >&2
  exit 2
fi

if ! podman image exists "$IMAGE" && [ -z "${DSH_CI_IMAGE:-}" ]; then
  # Which local reference holds this image is not fixed. A local build tags it
  # `localhost/rn-android:latest`; the runner pulls the published reference its
  # label pins and leaves the image under that name instead, with no tag at all
  # — podman renders that as `<none>`, which is not a reference anything can
  # run. The bytes are the same either way, so take whichever of the two this
  # machine actually has instead of telling a workstation to rebuild what is
  # already on disk.
  # No early exit here and no `head`: `set -o pipefail` above turns the SIGPIPE
  # either would hand the producer into this script's own failure, which is how
  # an earlier version of this block exited 141 saying nothing at all.
  matches=$(podman images --format '{{.Repository}} {{.Tag}} {{.Digest}}' \
    | awk '$1 ~ /(^|\/)rn-android$/ {
             if ($2 != "<none>") print $1 ":" $2;
             else if ($3 != "") print $1 "@" $3;
           }')
  fallback=${matches%%$'\n'*}
  if [ -n "$fallback" ]; then
    echo "container.sh: $IMAGE is absent; using $fallback" >&2
    IMAGE="$fallback"
  fi
fi

if ! podman image exists "$IMAGE"; then
  # A reference that names a registry is pulled by the `podman run` below and
  # needs nothing here; `localhost/<name>` is podman's spelling for "the image
  # in my own store" and can never be pulled, so only that kind is fatal.
  case "${IMAGE%%/*}" in
    "$IMAGE"|localhost)
      echo "toolchain image not built: $IMAGE" >&2
      echo "build it: PROXY=<http://host:port> bash docker/build-image.sh" >&2
      echo "or set DSH_CI_IMAGE to the published reference that script prints" >&2
      exit 1
      ;;
  esac
fi

case "$PWD" in
  "$REPO"*) WORKDIR="$PWD" ;;
  *)        WORKDIR="$REPO" ;;
esac

# A proxy on the host's own loopback means nothing inside the container:
# 127.0.0.1 there is the container itself, so a run that inherits one fails with
# "Connection refused" while the host's proxy is perfectly healthy. Measured —
# it is why a `pub get` through this script could not resolve while the same
# proxy worked from the shell. podman publishes the host as
# `host.containers.internal`, so point those variables at it instead.
for _var in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy; do
  _val="${!_var:-}"
  case "$_val" in
    *//127.0.0.1:*|*//localhost:*|*//\[::1\]:*)
      _new="${_val/\/\/127.0.0.1:/\/\/host.containers.internal:}"
      _new="${_new/\/\/localhost:/\/\/host.containers.internal:}"
      _new="${_new/\/\/\[::1\]:/\/\/host.containers.internal:}"
      printf -v "$_var" '%s' "$_new"
      echo "container.sh: $_var pointed at the host's loopback; using host.containers.internal" >&2
      ;;
  esac
done
unset _var _val _new

# Same allowances CI gives the job container; without them the JVM's shared
# memory and javac's file descriptors are too small to build this project.
TTY=(); [ -t 0 ] && TTY=(-t)

# The build inputs a workflow exports for `expo prebuild` and the release
# Gradle build. Each `--env NAME` forwards the host value only when the host
# sets it, so an unset variable stays unset inside the container (and the app
# config falls back exactly as it does in CI).
ENV_ARGS=(
  --env HTTP_PROXY --env HTTPS_PROXY --env http_proxy --env https_proxy
  --env NO_PROXY --env no_proxy
  --env DSH_BASE_URL
  --env DSH_APP_VERSION
  --env DSH_TELEMETRY_ENABLED
  --env DSH_DEBUG_OTLP_URL
  --env DSH_SOURCE_COMMIT
  --env DSH_SOURCE_REPO
  --env DSH_BUILD_NUMBER
  --env DSH_ANDROID_VERSION_CODE_FLOOR
  --env DSH_KEYSTORE_FILE
  --env DSH_KEYSTORE_PASSWORD
  --env DSH_KEY_ALIAS
  --env DSH_KEY_PASSWORD
  --env DSH_E2E_URL
  --env DSH_TEST_CONCURRENCY
)

exec podman run --rm -i "${TTY[@]}" \
  --shm-size=1g \
  --ulimit nofile=65536:65536 \
  --volume "$REPO:$REPO" \
  --workdir "$WORKDIR" \
  "${ENV_ARGS[@]}" \
  "$IMAGE" "$@"
