# BRUSH_DEBUG_PROJECT=1: after Brush's projection step (the one that decides which splats the camera sees), print how
# many splats got past each of its stages: opacity written (past the finite/depth/scale/rotation/opacity checks), tiles
# counted (on screen), radius written, and the two counters. For the LG Wing, where every splat ended up unseen
# (Brush's own test_forward_rendering: "no splats rendered", 2026-12-11) though the same build sees them on a OnePlus.
#   python brush-debug-project.py <brush source folder>
import pathlib
import sys

p = pathlib.Path(sys.argv[1]) / "crates/brush-render/src/render.rs"
s = p.read_text(encoding="utf-8")
old = """            let tp = TransactionPrimitive::<Self>::new(
                vec![],
                vec![],
                vec![num_visible_buf, num_intersections_buf],
                vec![],
            );
"""
new = """            if std::env::var("BRUSH_DEBUG_PROJECT").is_ok() {
                let tp = TransactionPrimitive::<Self>::new(
                    vec![opacities.clone(), max_radius.clone(), depths.clone()],
                    vec![],
                    vec![num_visible_buf.clone(), num_intersections_buf.clone(), intersect_counts.clone()],
                    vec![],
                );
                let d = <Self as TransactionOps<Self>>::tr_execute(tp).await.expect("debug readback");
                let f = |i: usize| d.read_floats[i].clone().try_into_vec::<f32>().unwrap_or_default();
                let u = |i: usize| d.read_ints[i].clone().try_into_vec::<u32>().unwrap_or_default();
                let (opac, radius, depth) = (f(0), f(1), f(2));
                let (nv, ni, counts) = (u(0), u(1), u(2));
                eprintln!(
                    "brush debug: {} splats, image {:?}: opacity>0 {}, tiles>0 {} (sum {}), radius>0 {}; num_visible {:?}, num_intersections {:?}; first opacities {:?}, first depths {:?}",
                    total_splats,
                    img_size,
                    opac.iter().filter(|v| **v > 0.0).count(),
                    counts.iter().filter(|v| **v > 0).count(),
                    counts.iter().map(|v| *v as u64).sum::<u64>(),
                    radius.iter().filter(|v| **v > 0.0).count(),
                    nv,
                    ni,
                    &opac[..opac.len().min(4)],
                    &depth[..depth.len().min(4)],
                );
            }
            let tp = TransactionPrimitive::<Self>::new(
                vec![],
                vec![],
                vec![num_visible_buf, num_intersections_buf],
                vec![],
            );
"""
if s.count(old) != 1:
    sys.exit("render.rs: the code to patch isn't there as expected")
p.write_text(s.replace(old, new), encoding="utf-8")
