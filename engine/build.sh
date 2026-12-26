#!/bin/sh
set -eu
cd "$(dirname "$0")"
target=wasm32-wasip1
case "$(rustc --version)" in
    "rustc 1.94.1 "*) ;;
    *) echo 'Rebuilding stuntnet.wasm requires Rust 1.94.1' >&2; exit 1 ;;
esac

# Use the installed standard library or fetch the same component locally.
root=$(rustc --print sysroot)
if [ ! -d "$root/lib/rustlib/$target" ]; then
    root="$PWD/target/sysroot-1.94.1"
    if [ ! -d "$root/lib/rustlib/$target" ]; then
        mkdir -p "$root"
        archive="$root/std.tar.xz"
        curl -fsSL "https://static.rust-lang.org/dist/2026-03-26/rust-std-1.94.1-$target.tar.xz" -o "$archive"
        echo "3d5073709bca32de85852e52c24e85e93574af59ddcc7fc7c56132de6c07a3cf  $archive" | shasum -a 256 -c -
        tar -xJf "$archive" --strip-components=2 -C "$root"
    fi
fi

# Keep source paths in panic messages independent of the build machine.
RUSTFLAGS="--sysroot=$root --remap-path-prefix=$PWD=/engine --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo" \
    nice -n 10 cargo build -j 4 --locked --release --target "$target"
file=target/$target/release/stuntnet.wasm
if [ "${1:-}" = --check ]; then
    cmp "$file" stuntnet.wasm
    nice -n 10 cargo test -j 4 --locked
else
    cp "$file" stuntnet.wasm
fi
