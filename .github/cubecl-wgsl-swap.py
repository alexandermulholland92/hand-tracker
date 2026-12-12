# cubecl (Brush's GPU kernels) with CUBECL_WGSL_DIR=<folder>: each kernel's WGSL is written there as
# <entry point>.orig.wgsl, and <entry point>.wgsl is used instead when it's there. For trying shader changes on a phone
# without a rebuild: the LG Wing's Adreno 620 driver compiles Brush's projection step so that it sees no splats, and
# whether it does changes with unrelated code around it (2026-12-11).
#   python cubecl-wgsl-swap.py <cargo's git checkouts folder>   (after cargo fetch; patches each cubecl checkout)
import pathlib
import sys

anchor = """            ModuleSource::Wgsl(source) => {
                let _ = cube_dim;
"""
added = """                // (Hand Tracker's Brush for Android: CUBECL_WGSL_DIR=<folder> writes each kernel's WGSL there as
                // <entry point>.orig.wgsl and uses <entry point>.wgsl instead when that's there.)
                let swapped = std::env::var("CUBECL_WGSL_DIR").ok().and_then(|dir| {
                    let _ = std::fs::write(format!("{dir}/{entrypoint_name}.orig.wgsl"), source);
                    let s = std::fs::read_to_string(format!("{dir}/{entrypoint_name}.wgsl")).ok()?;
                    eprintln!("cubecl: {entrypoint_name} from {dir}/{entrypoint_name}.wgsl");
                    Some(s)
                });
                let source: &str = swapped.as_deref().unwrap_or(source);
"""
found = 0
for f in pathlib.Path(sys.argv[1]).glob("*/*/crates/cubecl-wgpu/src/compute/artifact.rs"):
    s = f.read_text(encoding="utf-8")
    if "CUBECL_WGSL_DIR" in s:
        print(f"{f}: already done")
        found += 1
    elif s.count(anchor) == 1:
        f.write_text(s.replace(anchor, anchor + added), encoding="utf-8")
        print(f"{f}: done")
        found += 1
    else:
        print(f"{f}: not the code expected, left alone")
if not found:
    sys.exit("no cubecl-wgpu checkout to patch")
