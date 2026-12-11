# Brush without GPU subgroup operations: phones whose Vulkan has them for compute only (the LG Wing's Adreno 620:
# subgroup stages "compute" alone), which wgpu doesn't count as having them, so Brush's scan and sort kernels failed to
# compile there ("Shader requires capability SUBGROUP", 2026-12-10). The two places they're used become the cube's own
# shared memory: the cube-wide exclusive sum a Hillis-Steele scan over its 256 threads, the sort's 16-bin prefix the
# serial loop Brush already has for small planes. Same results; a little slower.
#   python brush-no-subgroups.py <brush source folder>
import pathlib
import sys

root = pathlib.Path(sys.argv[1])


def patch(rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        sys.exit(f"{rel}: the code to patch isn't there as expected")
    p.write_text(s.replace(old, new), encoding="utf-8")


scan = root / "crates/brush-scan/src/kernels.rs"
s = scan.read_text(encoding="utf-8")
start = s.index("#[cube]\npub fn cube_exclusive_sum(value: u32) -> (u32, u32) {")
end = s.index("/// Sum of `value` over the whole cube, returned to every thread.")
s = s[:start] + '''#[cube]
pub fn cube_exclusive_sum(value: u32) -> (u32, u32) {
    // (no subgroups: a Hillis-Steele scan in shared memory over the cube's WG threads; every cube using this is WG wide)
    let mut buf = Shared::new_slice(256usize);
    let idx = UNIT_POS as usize;
    buf[idx] = value;
    sync_cube();
    for i in 0u32..8u32 {
        let offset = 1u32 << i;
        let mut add = 0u32;
        if UNIT_POS >= offset {
            add = buf[(UNIT_POS - offset) as usize];
        }
        sync_cube();
        buf[idx] += add;
        sync_cube();
    }
    let inclusive = buf[idx];
    let total = buf[(WG - 1u32) as usize];
    sync_cube();
    (inclusive - value, total)
}

''' + s[end:]
scan.write_text(s, encoding="utf-8")

patch(
    "crates/brush-sort/src/kernels.rs",
    "    let subgroup_id = UNIT_POS / PLANE_DIM;\n\n",
    "",
)
patch(
    "crates/brush-sort/src/kernels.rs",
    """        if PLANE_DIM >= BIN_COUNT {
            let v = select(
                UNIT_POS_PLANE < BIN_COUNT,
                Atomic::load(&local_histogram[UNIT_POS_PLANE as usize]),
                0u32,
            );
            let inclusive = plane_inclusive_sum(v);
            if subgroup_id == 0u32 && UNIT_POS_PLANE < BIN_COUNT {
                lds_scratch[UNIT_POS_PLANE as usize] = inclusive;
            }
        } else if UNIT_POS == 0u32 {""",
    """        if UNIT_POS == 0u32 {""",
)
print("Brush patched: no subgroup operations")
