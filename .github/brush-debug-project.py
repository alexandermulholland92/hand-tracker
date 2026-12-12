# BRUSH_DEBUG_PROJECT=1 (=readout: only what it read back, the kernel itself unchanged): after Brush's projection step (the one that decides which splats the camera sees), print how
# many splats got past each of its stages, and which early exit each unseen splat took: each exit writes its number
# (negative) into the splat's max_radius, only in this mode (a comptime switch, so the normal kernel is unchanged).
# Also the first splat's numbers as the GPU holds them. For the LG Wing, where every splat ended up unseen (Brush's own
# test_forward_rendering: "no splats rendered", 2026-12-11; none even reached the opacity write) though the same build
# sees them on a OnePlus and a Mac.
#   python brush-debug-project.py <brush source folder>
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])


def patch(rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        sys.exit(f"{rel}: the code to patch isn't there as expected")
    p.write_text(s.replace(old, new), encoding="utf-8")


kern = "crates/brush-render/src/kernels/project_forward.rs"
patch(kern, "    #[comptime] camera_model: CameraModel,\n",
      "    #[comptime] camera_model: CameraModel,\n    #[comptime] debug_stages: bool,\n")
patch(kern, "    opacities[global_gid as usize] = 0.0f32;\n",
      "    opacities[global_gid as usize] = 0.0f32;\n    if debug_stages {\n        max_radius[global_gid as usize] = -1.0f32;\n    }\n")
p = root / kern
s = p.read_text(encoding="utf-8")
start = s.index("pub fn project_forward_kernel(")
body = s[start:]
parts = body.split("terminate!();")
if len(parts) != 12:
    sys.exit(f"{kern}: expected 11 early exits, found {len(parts) - 1}")
out = parts[0] + "terminate!();"  # (the first: past the last splat, nothing to write to)
for k, part in enumerate(parts[1:-1], start=2):
    out += part + f"if debug_stages {{ max_radius[global_gid as usize] = -{k}.0f32; }}\n        terminate!();"
out += parts[-1]
p.write_text(s[:start] + out, encoding="utf-8")

# Splat 0's numbers as the GPU worked them out (debug only), into the start of depths (nothing visible = nothing else
# writes there): 0 total splats, 1-2 image size, 3 its first number, 4 its raw opacity, 5-7 its camera-space position,
# 8 its first scale, 9 its rotation's length², 10 its opacity, 11-12 its place on screen, 13-14 its extent, 15 = 1 if
# it got past every check. -7777 = not reached.
def probe(after, writes):
    body = " ".join(f"depths[{i}] = {v};" for i, v in writes)
    patch(kern, after, after + f"    if debug_stages {{\n        if global_gid == 0u32 {{ {body} }}\n    }}\n")

probe("    let global_gid = ABSOLUTE_POS as u32;\n",
      [(0, "u.total_splats as f32"), (1, "u.img_w as f32"), (2, "u.img_h as f32"), (3, "transforms[0]"),
       (4, "raw_opacities[0]")] + [(i, "-7777.0f32") for i in range(5, 30)])
probe("    let mean_c = read_mean_viewspace(transforms, base, u);\n",
      [(5, "mean_c.x()"), (6, "mean_c.y()"), (7, "mean_c.z()")])
probe("    let scale = read_scale(transforms, base, u.log_scale_offset);\n", [(8, "scale.x()")])
# 16-17 its other two sizes, 18 the log-size offset, 19-21 the bit test on each size (1 = a real number), 22 its
# second size worked out again on its own, 23 the bit test on that; the sizes' bits into intersect_counts 0-3
patch(kern, "    let scale = read_scale(transforms, base, u.log_scale_offset);\n",
      "    let scale = read_scale(transforms, base, u.log_scale_offset);\n"
      "    if debug_stages {\n        if global_gid == 0u32 {\n"
      "            depths[16] = scale.y(); depths[17] = scale.z(); depths[18] = u.log_scale_offset;\n"
      "            depths[19] = select(is_finite_f32(scale.x()), 1.0f32, 0.0f32);\n"
      "            depths[20] = select(is_finite_f32(scale.y()), 1.0f32, 0.0f32);\n"
      "            depths[21] = select(is_finite_f32(scale.z()), 1.0f32, 0.0f32);\n"
      "            let e8 = f32::exp(transforms[base + 8] + u.log_scale_offset);\n"
      "            depths[22] = e8; depths[23] = select(is_finite_f32(e8), 1.0f32, 0.0f32);\n"
      "            intersect_counts[0] = u32::reinterpret(scale.x()); intersect_counts[1] = u32::reinterpret(scale.y());\n"
      "            intersect_counts[2] = u32::reinterpret(scale.z()); intersect_counts[3] = u32::reinterpret(e8);\n"
      "        }\n    }\n")
# 24-26 its 2D shape, 27-29 the bit test on each of those
probe("    let (cov, filter_comp) = compensate_cov2d(raw_cov, mip_splatting);\n",
      [(24, "cov.c00"), (25, "cov.c11"), (26, "cov.c01"), (27, "select(is_finite_f32(cov.c00), 1.0f32, 0.0f32)"),
       (28, "select(is_finite_f32(cov.c11), 1.0f32, 0.0f32)"), (29, "select(is_finite_f32(cov.c01), 1.0f32, 0.0f32)")])
probe("    let qnorm_sq = quat_unorm.dot(quat_unorm);\n", [(9, "qnorm_sq")])
probe("    let opac = floor.opac * filter_comp;\n", [(10, "opac")])
probe("    let (mean2d_x, mean2d_y) = project(mean_c, u.pinhole_params, camera_model);\n",
      [(11, "mean2d_x"), (12, "mean2d_y")])
probe("    let (ex, ey) = compute_bbox_extent(conic, power_threshold);\n", [(13, "ex"), (14, "ey")])
probe("    let bb = get_tile_bbox(mean2d_x, mean2d_y, ex, ey, u.tile_bw, u.tile_bh);\n", [(15, "1.0f32")])

ren = "crates/brush-render/src/render.rs"
patch(ren, "                bwd_info,\n                camera.camera_model,\n",
      "                bwd_info,\n                camera.camera_model,\n                std::env::var(\"BRUSH_DEBUG_PROJECT\").is_ok_and(|v| v != \"readout\"),\n")
patch(ren, """            let tp = TransactionPrimitive::<Self>::new(
                vec![],
                vec![],
                vec![num_visible_buf, num_intersections_buf],
                vec![],
            );
""", """            if std::env::var("BRUSH_DEBUG_PROJECT").is_ok() {
                let tp = TransactionPrimitive::<Self>::new(
                    vec![opacities.clone(), max_radius.clone(), depths.clone(), transforms.clone(), raw_opacities.clone()],
                    vec![],
                    vec![num_visible_buf.clone(), num_intersections_buf.clone(), intersect_counts.clone()],
                    vec![],
                );
                let d = <Self as TransactionOps<Self>>::tr_execute(tp).await.expect("debug readback");
                let f = |i: usize| d.read_floats[i].clone().try_into_vec::<f32>().unwrap_or_default();
                let u = |i: usize| d.read_ints[i].clone().try_into_vec::<u32>().unwrap_or_default();
                let (opac, radius, depth, tr, raw_op) = (f(0), f(1), f(2), f(3), f(4));
                let (nv, ni, counts) = (u(0), u(1), u(2));
                let mut exits = std::collections::BTreeMap::new();
                for v in radius.iter().filter(|v| **v <= 0.0) {
                    *exits.entry((-*v).round() as i32).or_insert(0usize) += 1;
                }
                eprintln!(
                    "brush debug: finite way {}; GPU allows {} storage buffers per step (cubecl's count, one kept back), subgroups {}-{}; {} splats, image {:?}: opacity>0 {}, tiles>0 {} (sum {}), radius>0 {}; num_visible {:?}, num_intersections {:?}; exits (0 = never started, 1 = started, 2.. = exit number) {:?}; first opacities {:?}, splat 0 probe {:?}, its sizes' bits {:?}; first splat on the GPU {:?}, raw opacities {:?}",
                    brush_finite_way(),
                    client.properties().hardware.max_bindings,
                    client.properties().hardware.plane_size_min,
                    client.properties().hardware.plane_size_max,
                    total_splats,
                    img_size,
                    opac.iter().filter(|v| **v > 0.0).count(),
                    counts.iter().filter(|v| **v > 0).count(),
                    counts.iter().map(|v| *v as u64).sum::<u64>(),
                    radius.iter().filter(|v| **v > 0.0).count(),
                    nv,
                    ni,
                    exits,
                    &opac[..opac.len().min(4)],
                    &depth[..depth.len().min(30)],
                    counts.iter().take(4).map(|v| format!("{v:08x}")).collect::<Vec<_>>(),
                    &tr[..tr.len().min(10)],
                    &raw_op[..raw_op.len().min(3)],
                );
            }
            let tp = TransactionPrimitive::<Self>::new(
                vec![],
                vec![],
                vec![num_visible_buf, num_intersections_buf],
                vec![],
            );
""")
