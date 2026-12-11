# Brush's backward pass adds each splat's gradients with float atomics where the GPU has them, else with a
# compare-and-swap loop over the float's bits. BRUSH_ATOMIC=cas makes it take the second way on any GPU, so that way
# can be checked where the first exists too (the LG Wing's Adreno 620 has only the second, and its splats came out
# untrained, 2026-12-11); the way taken is printed once.
#   python brush-atomic-choice.py <brush source folder>
import pathlib
import sys

p = pathlib.Path(sys.argv[1]) / "crates/brush-render/src/bwd/render_bwd.rs"
s = p.read_text(encoding="utf-8")
old = """            .contains(AtomicUsage::Add);
"""
new = """            .contains(AtomicUsage::Add)
            && std::env::var("BRUSH_ATOMIC").as_deref() != Ok("cas");
        {
            static SAID: std::sync::Once = std::sync::Once::new();
            SAID.call_once(|| eprintln!("brush: gradients added with {}", if hard_floats { "float atomics" } else { "compare-and-swap" }));
        }
"""
if s.count(old) != 1:
    sys.exit("render_bwd.rs: the code to patch isn't there as expected")
p.write_text(s.replace(old, new), encoding="utf-8")
