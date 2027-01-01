#!/usr/bin/env bash
# Promote an immutable digest: staging, rehearsal, then examination.
# Usage: IMAGE=ghcr.io/owner/lucid@sha256:... RELEASE_DIR=/private ops/release.sh staging|examination
set -euo pipefail
: "${IMAGE:?provide an image digest}" "${RELEASE_DIR:?private release folder}"
stage="${1:?staging or examination}"
[[ "$IMAGE" == *@sha256:* ]] || { echo "Refusing a mutable tag" >&2; exit 2; }
if [ "$stage" = examination ] && [ "$(cat "$RELEASE_DIR/staging.active" 2>/dev/null)" != "$IMAGE" ]; then
  echo "This digest has not passed staging" >&2; exit 2
fi
env_file="$RELEASE_DIR/$stage.env"
active="$RELEASE_DIR/$stage.active"
previous=$(cat "$active" 2>/dev/null || true)
set -a; . "$env_file"; set +a
compose() { IMAGE="$1" docker compose -p "lucid-$stage" --env-file "$env_file" "${@:2}"; }
launch() {
  compose "$1" up -d --no-build --wait --wait-timeout 150 &&
    compose "$1" exec -T edge nginx -s reload &&
    BASE_URL="http://127.0.0.1:${EDGE_PORT:-8080}" node scripts/gate.cjs
}
docker pull "$IMAGE"
[ -z "$previous" ] || compose "$previous" exec -T db pg_dump -U lucid -Fc lucid > "$RELEASE_DIR/$stage-before.dump"
if launch "$IMAGE"; then printf '%s' "$IMAGE" > "$active"; echo "Promoted to $stage"
else
  echo "Rehearsal failed; promotion halted" >&2
  [ -z "$previous" ] || launch "$previous"
  exit 1
fi
