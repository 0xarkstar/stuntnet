#!/bin/sh
# Rebuild floor_swap.wasm; with --check, run the tests and compare instead.
# Needs Rust 1.94.1 with wasm32v1-none and Stellar CLI 30.1.0 (STELLAR=<path>).
set -eu
cd "$(dirname "$0")"
stellar=${STELLAR:-stellar}
nice -n 10 "$stellar" contract build --locked --optimize --out-dir target/out
if [ "${1:-}" = --check ]; then
    cmp target/out/floor_swap.wasm floor_swap.wasm
    nice -n 10 cargo test -j 4 --locked
else
    cp target/out/floor_swap.wasm floor_swap.wasm
fi
