# Brush's backward pass adds each splat's gradients from many GPU threads at once: with the GPU's float atomics where
# it has them, else with a compare-and-swap loop over the float's bits. On the LG Wing (Adreno 620: no float atomics)
# every gradient came out 0 that way, so its splats never trained or grew (2026-12-11; Brush's own gradient checks
# pass both ways on a Mac). This adds a third way, with exchanges only, and BRUSH_ATOMIC=float|cas|xchg to choose
# (default: float where the GPU has it, else exchanges); the way taken is printed once.
#   python brush-atomic-choice.py <brush source folder>
import pathlib
import sys

root = pathlib.Path(sys.argv[1])


def patch(rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    if s.count(old) != 1:
        sys.exit(f"{rel}: the code to patch isn't there as expected")
    p.write_text(s.replace(old, new), encoding="utf-8")


kern = "crates/brush-render/src/bwd/kernels/rasterize_backwards.rs"
patch(kern, "#[derive(CubeType)]\npub struct CasAtomicAdd;\n", """#[derive(CubeType)]
pub struct CasAtomicAdd;

/// (Hand Tracker's patch) The same add with exchanges only: take what's there (leaving 0), add ours, put the sum
/// back; whatever another thread put there in between comes back out of that second exchange and is added in the
/// next round, so nothing is lost. For GPUs whose compare-and-swap doesn't work (the LG Wing's Adreno 620).
#[derive(CubeType)]
pub struct XchgAtomicAdd;
""")
patch(kern, "#[cube(launch)]\npub fn rasterize_backwards_kernel", """#[cube]
impl AtomicAddF32 for XchgAtomicAdd {
    type Storage = u32;
    fn add(target: &Atomic<u32>, val: f32) {
        let mut carry = val;
        while carry != 0.0f32 {
            let taken = f32::reinterpret(Atomic::exchange(target, 0u32));
            let sum = taken + carry;
            carry = f32::reinterpret(Atomic::exchange(target, u32::reinterpret(sum)));
        }
    }
}

#[cube(launch)]
pub fn rasterize_backwards_kernel""")

bwd = "crates/brush-render/src/bwd/render_bwd.rs"
patch(bwd, """        let hard_floats = client
            .properties()
            .atomic_type_usage(Type::atomic(Type::new(ElemType::Float(FloatKind::F32))))
            .contains(AtomicUsage::Add);
""", """        let hard_floats = client
            .properties()
            .atomic_type_usage(Type::atomic(Type::new(ElemType::Float(FloatKind::F32))))
            .contains(AtomicUsage::Add);
        // (Hand Tracker's patch: 0 float atomics, 1 compare-and-swap, 2 exchanges; see brush-atomic-choice.py)
        let way = match std::env::var("BRUSH_ATOMIC").as_deref() {
            Ok("cas") => 1u8,
            Ok("xchg") => 2u8,
            _ if hard_floats => 0u8,
            _ => 2u8,
        };
        {
            static SAID: std::sync::Once = std::sync::Once::new();
            SAID.call_once(|| eprintln!("brush: gradients added with {}", ["float atomics", "compare-and-swap", "exchanges"][way as usize]));
        }
""")
patch(bwd, "CasAtomicAdd, HfAtomicAdd, rasterize_backwards_kernel,", "CasAtomicAdd, HfAtomicAdd, XchgAtomicAdd, rasterize_backwards_kernel,")
p = root / bwd
s = p.read_text(encoding="utf-8")
if s.count("            if hard_floats {\n                rasterize_backwards_kernel::launch::<HfAtomicAdd>(") != 1:
    sys.exit(f"{bwd}: the launch isn't there as expected")
s = s.replace("            if hard_floats {\n                rasterize_backwards_kernel::launch::<HfAtomicAdd>(",
              "            if way == 0 {\n                rasterize_backwards_kernel::launch::<HfAtomicAdd>(")
start = s.index("            } else {\n                rasterize_backwards_kernel::launch::<CasAtomicAdd>(")
end = s.index("            }\n        });", start)
cas = s[start:end]
xchg = cas.replace("            } else {\n", "            } else {\n", 1).replace("<CasAtomicAdd>", "<XchgAtomicAdd>")
s = s[:start] + cas.replace("            } else {\n", "            } else if way == 1 {\n", 1) + xchg + s[end:]
p.write_text(s, encoding="utf-8")
