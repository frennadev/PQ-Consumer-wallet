#!/bin/sh
# Fetches the Falcon reference (PQClean, pinned commit) and builds falcon_ref. Idempotent.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
PQCLEAN_COMMIT=0586a824fc0d49df0b6b6e9179d8d15d06d0974f
SRC="$HERE/.build/PQClean"
if [ ! -d "$SRC/.git" ] || [ "$(git -C "$SRC" rev-parse HEAD)" != "$PQCLEAN_COMMIT" ]; then
  rm -rf "$SRC"; mkdir -p "$HERE/.build"
  git clone -q --filter=blob:none --no-checkout https://github.com/PQClean/PQClean.git "$SRC"
  git -C "$SRC" sparse-checkout set crypto_sign/falcon-512/clean common
  git -C "$SRC" checkout -q "$PQCLEAN_COMMIT"
fi
F="$SRC/crypto_sign/falcon-512/clean"
cc -O2 -std=c99 -I"$F" -I"$SRC/common" -o "$HERE/.build/falcon_ref" "$HERE/falcon_ref.c" "$F"/*.c "$SRC/common/fips202.c"
echo "built $HERE/.build/falcon_ref (PQClean $PQCLEAN_COMMIT)"
