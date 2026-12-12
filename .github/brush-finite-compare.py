# Brush's finite check by comparisons, not by testing a float's bits: is_finite_f32 (every finite check in its GPU
# kernels goes through it - the projection's culling, the colours' clamps, the densify gradients) was
# ((bits >> 23) & 0xFF) != 0xFF. The LG Wing's Adreno 620 driver compiles that wrongly for values worked out in the
# kernel (exp()'s results, the 2D covariance): it called finite values "not finite", so every splat was culled and
# nothing was seen or trained (2026-12-11, found by swapping the kernel's WGSL on the phone: with comparisons 997 of
# 1000 test splats seen, Brush's test passes). x >= -MAX && x <= MAX is the same answer: NaN fails both comparisons
# (unordered, as Brush's other "positive-phrased" guards already rely on) and +-Inf fails one.
#   python brush-finite-compare.py <brush source folder>
import pathlib
import sys

root = pathlib.Path(sys.argv[1])


def patch(rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        sys.exit(f"{rel}: the code to patch isn't there as expected")
    p.write_text(s.replace(old, new), encoding="utf-8")


patch("crates/brush-cube/src/lib.rs", """/// Bit-level finite check. NaN / ±Inf have an all-ones exponent.
#[cube]
pub fn is_finite_f32(x: f32) -> bool {
    let bits = u32::reinterpret(x);
    ((bits >> 23u32) & 0xFFu32) != 0xFFu32
}""", """/// Finite check by comparisons: NaN fails both (unordered), ±Inf one of them. (Not the bit test
/// ((bits >> 23) & 0xFF) != 0xFF: the LG Wing's Adreno 620 driver compiles that wrongly for values
/// worked out in the kernel, calling them not finite, so every splat was culled.)
#[cube]
pub fn is_finite_f32(x: f32) -> bool {
    x >= -3.4028235e38f32 && x <= 3.4028235e38f32
}""")
print("brush-finite-compare: is_finite_f32 by comparisons")
