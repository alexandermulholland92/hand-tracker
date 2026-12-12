# Brush's projection step: whether a splat's size is a real number is checked on the numbers it's made from (its log
# sizes, finite and small enough that exp() stays finite: ln of f32's largest is 88.72), not by bit-testing exp()'s
# results. On the LG Wing's Adreno 620 that bit test said "not a number" for every splat (sizes like 0.044), so the
# camera saw none and nothing trained (2026-12-11); the same build sees them on a OnePlus 9 Pro and a Mac.
# BRUSH_FINITE=bits (Brush's own) | inputs (the default) | cmp (exp()'s results and the 2D shape compared with a bound)
# | inputs-cmp, to compare them.
#   python brush-finite-check.py <brush source folder>
import pathlib
import sys

root = pathlib.Path(sys.argv[1])


def patch(rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        sys.exit(f"{rel}: the code to patch isn't there as expected")
    p.write_text(s.replace(old, new), encoding="utf-8")


kern = "crates/brush-render/src/kernels/project_forward.rs"
patch(kern, "    #[comptime] camera_model: CameraModel,\n) {\n",
      "    #[comptime] camera_model: CameraModel,\n    #[comptime] finite_way: u32,\n) {\n")
patch(kern, "    if !scale.is_finite() {\n", """    let mut scale_ok = scale.is_finite();
    if comptime![finite_way == 1u32 || finite_way == 3u32] {
        let ls_x = transforms[base + 7] + u.log_scale_offset;
        let ls_y = transforms[base + 8] + u.log_scale_offset;
        let ls_z = transforms[base + 9] + u.log_scale_offset;
        scale_ok = is_finite_f32(ls_x)
            && is_finite_f32(ls_y)
            && is_finite_f32(ls_z)
            && ls_x < 88.0f32
            && ls_y < 88.0f32
            && ls_z < 88.0f32;
    }
    if comptime![finite_way == 2u32] {
        scale_ok = scale.x() <= 3.0e38f32 && scale.y() <= 3.0e38f32 && scale.z() <= 3.0e38f32;
    }
    if !scale_ok {
""")
patch(kern, "    if !cov.is_finite() {\n", """    let mut cov_ok = cov.is_finite();
    if comptime![finite_way >= 2u32] {
        cov_ok = cov.c00 <= 3.0e38f32
            && cov.c00 >= -3.0e38f32
            && cov.c11 <= 3.0e38f32
            && cov.c11 >= -3.0e38f32
            && cov.c01 <= 3.0e38f32
            && cov.c01 >= -3.0e38f32;
    }
    if !cov_ok {
""")

ren = "crates/brush-render/src/render.rs"
patch(ren, "                bwd_info,\n                camera.camera_model,\n            );\n",
      "                bwd_info,\n                camera.camera_model,\n                brush_finite_way(),\n            );\n")
p = root / ren
p.write_text(p.read_text(encoding="utf-8").rstrip("\n") + """

/// How the projection step checks that a splat's size is a real number (brush-finite-check.py):
/// BRUSH_FINITE=bits | inputs (the default) | cmp | inputs-cmp.
pub(crate) fn brush_finite_way() -> u32 {
    match std::env::var("BRUSH_FINITE").as_deref() {
        Ok("bits") => 0,
        Ok("cmp") => 2,
        Ok("inputs-cmp") => 3,
        _ => 1,
    }
}
""", encoding="utf-8")
