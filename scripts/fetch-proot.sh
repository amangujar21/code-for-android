#!/usr/bin/env bash
# Downloads Termux's Android build of proot and the two libraries it links against,
# checks them against pinned SHA-256s, and copies the binaries into the app's assets (committed).
# Termux drops old package versions from its repo, so the pins need bumping when a URL 404s
# (take Filename and SHA256 from .../binary-aarch64/Packages).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
assets="$here/../app/src/main/assets/runtime"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

repo=https://packages.termux.dev/apt/termux-main
debs=(
  "pool/main/p/proot/proot_5.1.107.102_aarch64.deb 10a394b585c2fc2b2c8502544f4e5f1be581dc8bfff79e8ba62f16207423e030"
  "pool/main/libt/libtalloc/libtalloc_2.5.0_aarch64.deb 556591f43bb773ad8777e1a29522640866a55f95dab71914418b94a8c58ad5a7"
  "pool/main/liba/libandroid-shmem/libandroid-shmem_0.7_aarch64.deb 0da3a24d558b93c92bcf8d611e0826a99ff96e396b148e6cdf33b47c47c57ff6"
)

mkdir -p "$work/debs" "$work/out"
for entry in "${debs[@]}"; do
  read -r path sha <<<"$entry"
  file="$work/debs/$(basename "$path")"
  curl -fsSL "$repo/$path" -o "$file"
  echo "$sha  $file" | sha256sum -c --quiet -
  python -I "$here/undeb.py" "$file" "$work/out"
done

rm -rf "$assets"
mkdir -p "$assets"
cp "$work/out/proot" "$work/out/loader" "$work/out/loader32" "$work/out/libandroid-shmem.so" "$assets/"
# proot asks for the soname, not the versioned file name.
cp "$work/out"/libtalloc.so.2.* "$assets/libtalloc.so.2"
ls -l "$assets"
