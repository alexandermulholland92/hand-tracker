# Brush's training made ~10x faster on phone graphics such as the LG Wing's Adreno 620 (the user, 2026-12-10, of
# ~70 minutes for a quick build: "Can you optimize it to be any faster, that's a bit ludicrous").
#
# Measured on the Wing (cubecl's profile, 640-pixel pictures): one kernel, the image loss's backward pass
# (image_loss_backward_kernel, L1 + SSIM), took ~650 ms of each ~700 ms training step; the whole rest of the step
# (rendering, its backward pass, sorting, the optimizer) ~10 ms. It's written for Apple's chips: one 8 x 8 tile of
# pixels per workgroup holding a 28 x 28 window and two blurs of it in 16 KB of shared memory, so only one or two
# workgroups (64 threads each) fit on each of the Adreno's cores at a time, every pixel is loaded ~12 times, and
# unrolled it's ~7,000 lines of shader.
#
# Here the same maths runs as four plain passes through memory instead (no shared memory, 16 x 16 threads per
# workgroup, every pixel loaded ~11 times per pass by neighbours that share the GPU's cache):
#   1. along each row: the 11-tap Gaussian sums of x, x^2, y, y^2 and xy (x = the rendering, y = the picture),
#   2. down each column: the blurred means and (co)variances, SSIM's partial derivatives times the loss's gradient,
#   3. those three blurred along each row,
#   4. down each column, plus the L1 term: the gradient of the loss with respect to each pixel.
# and the forward loss (Brush's other shared-memory kernel, ~34 ms a step on the Wing after the above) as pass 1
# then the loss down each column, summed per tile as Brush sums it.
# The image's edges are padded as Brush's kernel pads them (the rendering with 0, the picture with 0, or the
# background colour when it's composited). Brush's own kernel is kept (use_tiled_backward(true)), and a test
# (tests/split_backward.rs, run on GitHub's Mac by the workflow) checks the two agree (the loss and its gradient) on odd-sized images with each
# of the loss's options.
#
#   python3 brush-split-ssim.py <brush source folder>
import pathlib
import sys

root = pathlib.Path(sys.argv[1])
lib = root / "crates/brush-loss/src/lib.rs"
s = lib.read_text()


def swap(old, new, count=1):
    global s
    if s.count(old) != count:
        raise SystemExit(f"brush-split-ssim: expected {count} of {old[:70]!r}, found {s.count(old)}")
    s = s.replace(old, new)


KERNELS = r'''
    // ---- Hand Tracker's patch (.github/brush-split-ssim.py): the backward pass in four plain passes ----

    /// The rendering's and the (composited) picture's value at `(y, x)` of channel `c`: the padding's when `oob`.
    #[cube]
    #[allow(clippy::too_many_arguments)]
    fn split_pair<F: Float>(
        pred: &Tensor<F>,
        gt_packed: &Tensor<u32>,
        c: u32,
        y: u32,
        x: u32,
        oob: bool,
        cn: u32,
        w: u32,
        bg_c: F,
        #[comptime] composite: bool,
    ) -> (F, F) {
        let pv = read_pred::<F>(pred, c, y, x, oob, cn, w);
        let (gt_c, gt_a) = read_gt::<F>(gt_packed, c, y, x, oob, w);
        let gt_eff = if composite {
            gt_c + (F::cast_from(1.0_f32) - gt_a) * bg_c
        } else {
            gt_c
        };
        (pv, gt_eff)
    }

    /// Pass 1: along each row, the Gaussian sums of x, x^2, y, y^2, xy into `sums` (`[5, 3, H, W]`).
    #[allow(clippy::too_many_arguments)]
    #[cube(launch)]
    pub fn split_rows_kernel<F: Float>(
        pred: &Tensor<F>,
        gt_packed: &Tensor<u32>,
        sums: &mut Tensor<F>,
        h: u32,
        w: u32,
        cn: u32,
        bg_r: f32,
        bg_g: f32,
        bg_b: f32,
        #[comptime] composite: bool,
    ) {
        let c = CUBE_POS_Z;
        let y = CUBE_POS_Y * BLOCK_Y + UNIT_POS_Y;
        let x = CUBE_POS_X * BLOCK_X + UNIT_POS_X;
        if y >= h || x >= w {
            terminate!();
        }
        let bg_c = if composite {
            if c == 0u32 {
                F::cast_from(bg_r)
            } else if c == 1u32 {
                F::cast_from(bg_g)
            } else {
                F::cast_from(bg_b)
            }
        } else {
            F::cast_from(0.0_f32)
        };
        let mut sum_x = F::cast_from(0.0_f32);
        let mut sum_x2 = F::cast_from(0.0_f32);
        let mut sum_y = F::cast_from(0.0_f32);
        let mut sum_y2 = F::cast_from(0.0_f32);
        let mut sum_xy = F::cast_from(0.0_f32);
        #[unroll]
        for d in 1u32..6u32 {
            let w_d = gw::<F>(comptime![5u32 - d]);
            let lo = x < d;
            let (xl, yl) = split_pair::<F>(
                pred,
                gt_packed,
                c,
                y,
                x - select(lo, 0u32, d),
                lo,
                cn,
                w,
                bg_c,
                composite,
            );
            let hi = x + d >= w;
            let (xr, yr) = split_pair::<F>(
                pred,
                gt_packed,
                c,
                y,
                select(hi, x, x + d),
                hi,
                cn,
                w,
                bg_c,
                composite,
            );
            sum_x += (xl + xr) * w_d;
            sum_x2 += (xl * xl + xr * xr) * w_d;
            sum_y += (yl + yr) * w_d;
            sum_y2 += (yl * yl + yr * yr) * w_d;
            sum_xy += (xl * yl + xr * yr) * w_d;
        }
        let (xc, yc) = split_pair::<F>(pred, gt_packed, c, y, x, false, cn, w, bg_c, composite);
        let wc = gw::<F>(5u32);
        sum_x += xc * wc;
        sum_x2 += xc * xc * wc;
        sum_y += yc * wc;
        sum_y2 += yc * yc * wc;
        sum_xy += xc * yc * wc;
        let plane = h * w;
        let k = 3u32 * plane;
        let i = c * plane + y * w + x;
        sums[i as usize] = sum_x;
        sums[(i + k) as usize] = sum_x2;
        sums[(i + 2u32 * k) as usize] = sum_y;
        sums[(i + 3u32 * k) as usize] = sum_y2;
        sums[(i + 4u32 * k) as usize] = sum_xy;
    }

    /// Pass 2: down each column, SSIM's partials times the loss's gradient into `parts` (`[3, 3, H, W]`). A row
    /// above or below the image sums padding only: x = 0 and y = the background (0 unless composited).
    #[allow(clippy::too_many_arguments)]
    #[cube(launch)]
    pub fn split_partials_kernel<F: Float>(
        sums: &Tensor<F>,
        gt_packed: &Tensor<u32>,
        dl_dpartials: &Tensor<F>,
        parts: &mut Tensor<F>,
        h: u32,
        w: u32,
        rgb_weight: f32,
        bg_r: f32,
        bg_g: f32,
        bg_b: f32,
        #[comptime] composite: bool,
        #[comptime] mask: bool,
    ) {
        let c = CUBE_POS_Z;
        let y = CUBE_POS_Y * BLOCK_Y + UNIT_POS_Y;
        let x = CUBE_POS_X * BLOCK_X + UNIT_POS_X;
        if y >= h || x >= w {
            terminate!();
        }
        let bg_c = if composite {
            if c == 0u32 {
                F::cast_from(bg_r)
            } else if c == 1u32 {
                F::cast_from(bg_g)
            } else {
                F::cast_from(bg_b)
            }
        } else {
            F::cast_from(0.0_f32)
        };
        let zero = F::cast_from(0.0_f32);
        let bg_sq = bg_c * bg_c;
        let plane = h * w;
        let k = 3u32 * plane;
        let col = c * plane + x;
        let mut out0 = F::cast_from(0.0_f32);
        let mut out1 = F::cast_from(0.0_f32);
        let mut out2 = F::cast_from(0.0_f32);
        let mut out3 = F::cast_from(0.0_f32);
        let mut out4 = F::cast_from(0.0_f32);
        #[unroll]
        for d in 1u32..6u32 {
            let w_d = gw::<F>(comptime![5u32 - d]);
            let up = y < d;
            let down = y + d >= h;
            let it = col + (y - select(up, 0u32, d)) * w;
            let ib = col + select(down, y, y + d) * w;
            out0 += (select(up, zero, sums[it as usize]) + select(down, zero, sums[ib as usize])) * w_d;
            out1 += (select(up, zero, sums[(it + k) as usize])
                + select(down, zero, sums[(ib + k) as usize]))
                * w_d;
            out2 += (select(up, bg_c, sums[(it + 2u32 * k) as usize])
                + select(down, bg_c, sums[(ib + 2u32 * k) as usize]))
                * w_d;
            out3 += (select(up, bg_sq, sums[(it + 3u32 * k) as usize])
                + select(down, bg_sq, sums[(ib + 3u32 * k) as usize]))
                * w_d;
            out4 += (select(up, zero, sums[(it + 4u32 * k) as usize])
                + select(down, zero, sums[(ib + 4u32 * k) as usize]))
                * w_d;
        }
        let ic = col + y * w;
        let wc = gw::<F>(5u32);
        out0 += sums[ic as usize] * wc;
        out1 += sums[(ic + k) as usize] * wc;
        out2 += sums[(ic + 2u32 * k) as usize] * wc;
        out3 += sums[(ic + 3u32 * k) as usize] * wc;
        out4 += sums[(ic + 4u32 * k) as usize] * wc;

        let two = F::cast_from(2.0_f32);
        let mu1 = out0;
        let mu2 = out2;
        let mu1_sq = mu1 * mu1;
        let mu2_sq = mu2 * mu2;
        let sigma1_sq = F::max(zero, out1 - mu1_sq);
        let sigma2_sq = F::max(zero, out3 - mu2_sq);
        let sigma12 = out4 - mu1 * mu2;
        let a = mu1_sq + mu2_sq + F::new(C1);
        let b = sigma1_sq + sigma2_sq + F::new(C2);
        let c_top = two * mu1 * mu2 + F::new(C1);
        let d_top = two * sigma12 + F::new(C2);
        let inv_b = F::cast_from(1.0_f32) / b;
        let inv_ab = F::cast_from(1.0_f32) / (a * b);
        let cd = c_top * d_top * inv_ab;
        let clamped = cd < F::cast_from(-1.0_f32) || cd > F::cast_from(1.0_f32);
        let dmu1 = if clamped {
            zero
        } else {
            two * inv_ab * (mu2 * (d_top - c_top) - mu1 * cd * (b - a))
        };
        let dsigma1 = if clamped { zero } else { -cd * inv_b };
        let dsigma12 = if clamped { zero } else { two * c_top * inv_ab };

        let mut chain = chain_at::<F>(dl_dpartials, c, y, x, h, w, F::cast_from(rgb_weight));
        if mask {
            let (_unused, gt_a) = read_gt::<F>(gt_packed, c, y, x, false, w);
            chain = chain * gt_a;
        }
        parts[ic as usize] = dmu1 * chain;
        parts[(ic + k) as usize] = dsigma1 * chain;
        parts[(ic + 2u32 * k) as usize] = dsigma12 * chain;
    }

    /// Pass 3: the three partials blurred along each row into `blurred` (`[3, 3, H, W]`; 0 beyond the image).
    #[cube(launch)]
    pub fn split_rows2_kernel<F: Float>(parts: &Tensor<F>, blurred: &mut Tensor<F>, h: u32, w: u32) {
        let c = CUBE_POS_Z;
        let y = CUBE_POS_Y * BLOCK_Y + UNIT_POS_Y;
        let x = CUBE_POS_X * BLOCK_X + UNIT_POS_X;
        if y >= h || x >= w {
            terminate!();
        }
        let zero = F::cast_from(0.0_f32);
        let plane = h * w;
        let k = 3u32 * plane;
        let row = c * plane + y * w;
        let mut a0 = F::cast_from(0.0_f32);
        let mut a1 = F::cast_from(0.0_f32);
        let mut a2 = F::cast_from(0.0_f32);
        #[unroll]
        for d in 1u32..6u32 {
            let w_d = gw::<F>(comptime![5u32 - d]);
            let lo = x < d;
            let hi = x + d >= w;
            let il = row + x - select(lo, 0u32, d);
            let ir = row + select(hi, x, x + d);
            a0 += (select(lo, zero, parts[il as usize]) + select(hi, zero, parts[ir as usize])) * w_d;
            a1 += (select(lo, zero, parts[(il + k) as usize]) + select(hi, zero, parts[(ir + k) as usize])) * w_d;
            a2 += (select(lo, zero, parts[(il + 2u32 * k) as usize])
                + select(hi, zero, parts[(ir + 2u32 * k) as usize]))
                * w_d;
        }
        let ic = row + x;
        let wc = gw::<F>(5u32);
        a0 += parts[ic as usize] * wc;
        a1 += parts[(ic + k) as usize] * wc;
        a2 += parts[(ic + 2u32 * k) as usize] * wc;
        blurred[ic as usize] = a0;
        blurred[(ic + k) as usize] = a1;
        blurred[(ic + 2u32 * k) as usize] = a2;
    }

    /// Forward (training's reduced form): down each column from `sums`, the L1 + SSIM loss per pixel, summed per
    /// 16 x 16 tile into `partials` as Brush's kernel sums it (`[planes, tiles]`; alpha at `c == 3`).
    #[allow(clippy::assign_op_pattern, clippy::fn_params_excessive_bools, clippy::too_many_arguments)]
    #[cube(launch)]
    pub fn split_loss_kernel<F: Float>(
        pred: &Tensor<F>,
        gt_packed: &Tensor<u32>,
        sums: &Tensor<F>,
        partials: &mut Tensor<F>,
        h: u32,
        w: u32,
        cn: u32,
        l1_weight: f32,
        ssim_weight: f32,
        rgb_weight: f32,
        alpha_weight: f32,
        bg_r: f32,
        bg_g: f32,
        bg_b: f32,
        #[comptime] composite: bool,
        #[comptime] mask: bool,
    ) {
        let c = CUBE_POS_Z;
        let pix_y = CUBE_POS_Y * BLOCK_Y + UNIT_POS_Y;
        let pix_x = CUBE_POS_X * BLOCK_X + UNIT_POS_X;
        let in_bounds = pix_x < w && pix_y < h;
        let tile_id = CUBE_POS_Y * CUBE_COUNT_X + CUBE_POS_X;
        // (a thread past the image's edge reads a pixel inside it; its loss isn't counted)
        let y = select(in_bounds, pix_y, 0u32);
        let x = select(in_bounds, pix_x, 0u32);
        let zero = F::cast_from(0.0_f32);
        if c == 3u32 {
            let idx = ((y * w + x) * cn + 3u32) as usize;
            let (_, gt_a) = read_gt::<F>(gt_packed, 0u32, y, x, false, w);
            let mut v = F::abs(pred[idx] - gt_a);
            if mask {
                v = v * gt_a;
            }
            let total = tile_sum::<F>(select(in_bounds, v, zero));
            if UNIT_POS == 0u32 {
                partials[(3u32 * num_tiles(h, w) + tile_id) as usize] =
                    total * F::cast_from(alpha_weight);
            }
            terminate!();
        }
        let bg_c = if composite {
            if c == 0u32 {
                F::cast_from(bg_r)
            } else if c == 1u32 {
                F::cast_from(bg_g)
            } else {
                F::cast_from(bg_b)
            }
        } else {
            F::cast_from(0.0_f32)
        };
        let bg_sq = bg_c * bg_c;
        let plane = h * w;
        let k = 3u32 * plane;
        let col = c * plane + x;
        let mut out0 = F::cast_from(0.0_f32);
        let mut out1 = F::cast_from(0.0_f32);
        let mut out2 = F::cast_from(0.0_f32);
        let mut out3 = F::cast_from(0.0_f32);
        let mut out4 = F::cast_from(0.0_f32);
        #[unroll]
        for d in 1u32..6u32 {
            let w_d = gw::<F>(comptime![5u32 - d]);
            let up = y < d;
            let down = y + d >= h;
            let it = col + (y - select(up, 0u32, d)) * w;
            let ib = col + select(down, y, y + d) * w;
            out0 += (select(up, zero, sums[it as usize]) + select(down, zero, sums[ib as usize])) * w_d;
            out1 += (select(up, zero, sums[(it + k) as usize])
                + select(down, zero, sums[(ib + k) as usize]))
                * w_d;
            out2 += (select(up, bg_c, sums[(it + 2u32 * k) as usize])
                + select(down, bg_c, sums[(ib + 2u32 * k) as usize]))
                * w_d;
            out3 += (select(up, bg_sq, sums[(it + 3u32 * k) as usize])
                + select(down, bg_sq, sums[(ib + 3u32 * k) as usize]))
                * w_d;
            out4 += (select(up, zero, sums[(it + 4u32 * k) as usize])
                + select(down, zero, sums[(ib + 4u32 * k) as usize]))
                * w_d;
        }
        let ic = col + y * w;
        let wc = gw::<F>(5u32);
        out0 += sums[ic as usize] * wc;
        out1 += sums[(ic + k) as usize] * wc;
        out2 += sums[(ic + 2u32 * k) as usize] * wc;
        out3 += sums[(ic + 3u32 * k) as usize] * wc;
        out4 += sums[(ic + 4u32 * k) as usize] * wc;

        let two = F::cast_from(2.0_f32);
        let mu1 = out0;
        let mu2 = out2;
        let mu1_sq = mu1 * mu1;
        let mu2_sq = mu2 * mu2;
        let sigma1_sq = F::max(zero, out1 - mu1_sq);
        let sigma2_sq = F::max(zero, out3 - mu2_sq);
        let sigma12 = out4 - mu1 * mu2;
        let a = mu1_sq + mu2_sq + F::new(C1);
        let b = sigma1_sq + sigma2_sq + F::new(C2);
        let c_top = two * mu1 * mu2 + F::new(C1);
        let d_top = two * sigma12 + F::new(C2);
        let raw = (c_top * d_top) / (a * b);
        let val = clamp(raw, F::cast_from(-1.0_f32), F::cast_from(1.0_f32));

        let (p1, p2) = split_pair::<F>(pred, gt_packed, c, y, x, false, cn, w, bg_c, composite);
        let l1 = F::abs(p1 - p2);
        let mut loss_v = F::cast_from(l1_weight) * l1 + F::cast_from(ssim_weight) * val;
        if mask {
            let (_, gt_a) = read_gt::<F>(gt_packed, c, y, x, false, w);
            loss_v = loss_v * gt_a;
        }
        let total = tile_sum::<F>(select(in_bounds, loss_v, zero));
        if UNIT_POS == 0u32 {
            partials[(c * num_tiles(h, w) + tile_id) as usize] = total * F::cast_from(rgb_weight);
        }
    }

    /// Pass 4: down each column, plus the L1 term: `dL/dpred` (`[H, W, C]`). Alpha (`c == 3`) as Brush's kernel.
    #[allow(clippy::assign_op_pattern, clippy::fn_params_excessive_bools, clippy::too_many_arguments)]
    #[cube(launch)]
    pub fn split_final_kernel<F: Float>(
        pred: &Tensor<F>,
        gt_packed: &Tensor<u32>,
        dl_dpartials: &Tensor<F>,
        blurred: &Tensor<F>,
        dl_dpred: &mut Tensor<F>,
        h: u32,
        w: u32,
        cn: u32,
        l1_weight: f32,
        ssim_weight: f32,
        rgb_weight: f32,
        alpha_weight: f32,
        bg_r: f32,
        bg_g: f32,
        bg_b: f32,
        #[comptime] composite: bool,
        #[comptime] mask: bool,
        #[comptime] alpha_match: bool,
    ) {
        let c = CUBE_POS_Z;
        let pix_y = CUBE_POS_Y * BLOCK_Y + UNIT_POS_Y;
        let pix_x = CUBE_POS_X * BLOCK_X + UNIT_POS_X;
        if pix_y >= h || pix_x >= w {
            terminate!();
        }
        if c == 3u32 {
            let idx = ((pix_y * w + pix_x) * cn + 3u32) as usize;
            let mut g = F::cast_from(0.0_f32);
            if alpha_match {
                let (_, gt_a) = read_gt::<F>(gt_packed, 0u32, pix_y, pix_x, false, w);
                let diff = pred[idx] - gt_a;
                let zero = F::cast_from(0.0_f32);
                let sign = if diff > zero {
                    F::cast_from(1.0_f32)
                } else if diff < zero {
                    F::cast_from(-1.0_f32)
                } else {
                    zero
                };
                let mut chain = chain_at::<F>(
                    dl_dpartials,
                    3u32,
                    pix_y,
                    pix_x,
                    h,
                    w,
                    F::cast_from(alpha_weight),
                );
                if mask {
                    chain = chain * gt_a;
                }
                g = sign * chain;
            }
            dl_dpred[idx] = g;
            terminate!();
        }
        let bg_c = if composite {
            if c == 0u32 {
                F::cast_from(bg_r)
            } else if c == 1u32 {
                F::cast_from(bg_g)
            } else {
                F::cast_from(bg_b)
            }
        } else {
            F::cast_from(0.0_f32)
        };
        let zero = F::cast_from(0.0_f32);
        let plane = h * w;
        let k = 3u32 * plane;
        let col = c * plane + pix_x;
        let mut s0 = F::cast_from(0.0_f32);
        let mut s1 = F::cast_from(0.0_f32);
        let mut s2 = F::cast_from(0.0_f32);
        #[unroll]
        for d in 1u32..6u32 {
            let w_d = gw::<F>(comptime![5u32 - d]);
            let up = pix_y < d;
            let down = pix_y + d >= h;
            let it = col + (pix_y - select(up, 0u32, d)) * w;
            let ib = col + select(down, pix_y, pix_y + d) * w;
            s0 += (select(up, zero, blurred[it as usize]) + select(down, zero, blurred[ib as usize])) * w_d;
            s1 += (select(up, zero, blurred[(it + k) as usize])
                + select(down, zero, blurred[(ib + k) as usize]))
                * w_d;
            s2 += (select(up, zero, blurred[(it + 2u32 * k) as usize])
                + select(down, zero, blurred[(ib + 2u32 * k) as usize]))
                * w_d;
        }
        let ic = col + pix_y * w;
        let wc = gw::<F>(5u32);
        s0 += blurred[ic as usize] * wc;
        s1 += blurred[(ic + k) as usize] * wc;
        s2 += blurred[(ic + 2u32 * k) as usize] * wc;

        let pix_idx = ((pix_y * w + pix_x) * cn + c) as usize;
        let p1 = pred[pix_idx];
        let (gt_c, gt_a) = read_gt::<F>(gt_packed, c, pix_y, pix_x, false, w);
        let gt_eff = if composite {
            gt_c + (F::cast_from(1.0_f32) - gt_a) * bg_c
        } else {
            gt_c
        };
        let ssim_grad = s0 + (F::cast_from(2.0_f32) * p1) * s1 + gt_eff * s2;
        let diff = p1 - gt_eff;
        let l1_sign = if diff > zero {
            F::cast_from(1.0_f32)
        } else if diff < zero {
            F::cast_from(-1.0_f32)
        } else {
            zero
        };
        let mut chain_centre = chain_at::<F>(
            dl_dpartials,
            c,
            pix_y,
            pix_x,
            h,
            w,
            F::cast_from(rgb_weight),
        );
        if mask {
            chain_centre = chain_centre * gt_a;
        }
        dl_dpred[pix_idx] = F::cast_from(ssim_weight) * ssim_grad
            + F::cast_from(l1_weight) * l1_sign * chain_centre;
    }

'''

swap("    /// Decode `gt_packed` to `[H, W, 3]` f32 RGB.", KERNELS + "    /// Decode `gt_packed` to `[H, W, 3]` f32 RGB.")

swap("fn launch_image_forward(\n", "fn launch_image_forward_tiled(\n")

FORWARD = r"""/// (Hand Tracker's patch) Training's forward loss: the rows pass, then the loss down each column. The per-pixel
/// map for eval stays Brush's kernel.
fn launch_image_forward(
    pred: CubeTensor,
    gt_packed: CubeTensor,
    cfg: ImageLossConfig,
    reduce: bool,
) -> CubeTensor {
    use burn::cubecl::prelude::CubeDim;

    if !reduce || TILED_BACKWARD.load(std::sync::atomic::Ordering::Relaxed) {
        return launch_image_forward_tiled(pred, gt_packed, cfg, reduce);
    }
    let pred = into_contiguous(pred);
    let gt_packed = into_contiguous(gt_packed);
    let (h, w, cn) = image_dims(&pred, &gt_packed);
    let planes = planes(&cfg, cn);
    let (rgb_weight, alpha_weight) = channel_weights(&cfg, h, w);
    let composite = cfg.composite_bg.is_some();
    let bg = cfg.composite_bg.unwrap_or(Vec3::ZERO);
    let device = pred.device.clone();
    let plane = h as usize * w as usize;
    let sums = create_tensor([5 * 3 * plane], &device, DType::F32);
    let partials = create_tensor(
        [planes as usize, loss_tiles(h as usize, w as usize)],
        &device,
        DType::F32,
    );
    let client = pred.client.clone();
    let dim = CubeDim::new_2d(kernels::BLOCK_X, kernels::BLOCK_Y);
    kernels::split_rows_kernel::launch::<f32>(
        &client,
        cube_count_3d(3, h, w),
        dim,
        pred.clone().into_tensor_arg(),
        gt_packed.clone().into_tensor_arg(),
        sums.clone().into_tensor_arg(),
        h,
        w,
        cn,
        bg.x,
        bg.y,
        bg.z,
        composite,
    );
    kernels::split_loss_kernel::launch::<f32>(
        &client,
        cube_count_3d(planes, h, w),
        dim,
        pred.into_tensor_arg(),
        gt_packed.into_tensor_arg(),
        sums.into_tensor_arg(),
        partials.clone().into_tensor_arg(),
        h,
        w,
        cn,
        cfg.l1_weight,
        cfg.ssim_weight,
        rgb_weight,
        alpha_weight,
        bg.x,
        bg.y,
        bg.z,
        composite,
        cfg.mask,
    );
    partials
}

"""
swap("fn launch_image_forward_tiled(\n", FORWARD + "fn launch_image_forward_tiled(\n")

swap("fn launch_image_backward(\n", "fn launch_image_backward_tiled(\n")

HOST = r'''/// (Hand Tracker's patch) Brush's own single-kernel backward pass instead of the four-pass one, for comparing.
static TILED_BACKWARD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Use Brush's own single-kernel backward pass (`true`) or the four-pass one (`false`, the default).
pub fn use_tiled_backward(on: bool) {
    TILED_BACKWARD.store(on, std::sync::atomic::Ordering::Relaxed);
}

fn launch_image_backward(
    pred: CubeTensor,
    gt_packed: CubeTensor,
    dl_dpartials: CubeTensor,
    cfg: ImageLossConfig,
) -> CubeTensor {
    use burn::cubecl::prelude::CubeDim;

    if TILED_BACKWARD.load(std::sync::atomic::Ordering::Relaxed) {
        return launch_image_backward_tiled(pred, gt_packed, dl_dpartials, cfg);
    }
    let pred = into_contiguous(pred);
    let gt_packed = into_contiguous(gt_packed);
    let dl_dpartials = into_contiguous(dl_dpartials);
    let (h, w, cn) = image_dims(&pred, &gt_packed);
    let alpha_match = alpha_match(&cfg, cn);
    let (rgb_weight, alpha_weight) = channel_weights(&cfg, h, w);
    assert_eq!(
        dl_dpartials.shape().as_slice(),
        &[
            planes(&cfg, cn) as usize,
            loss_tiles(h as usize, w as usize)
        ],
        "dl_dpartials must be [planes, tiles]"
    );

    let composite = cfg.composite_bg.is_some();
    let bg = cfg.composite_bg.unwrap_or(Vec3::ZERO);
    let device = pred.device.clone();
    let plane = h as usize * w as usize;
    let sums = create_tensor([5 * 3 * plane], &device, DType::F32);
    let parts = create_tensor([3 * 3 * plane], &device, DType::F32);
    let blurred = create_tensor([3 * 3 * plane], &device, DType::F32);
    let dl_dpred = create_tensor([h as usize, w as usize, cn as usize], &device, DType::F32);
    let client = pred.client.clone();
    let dim = CubeDim::new_2d(kernels::BLOCK_X, kernels::BLOCK_Y);

    kernels::split_rows_kernel::launch::<f32>(
        &client,
        cube_count_3d(3, h, w),
        dim,
        pred.clone().into_tensor_arg(),
        gt_packed.clone().into_tensor_arg(),
        sums.clone().into_tensor_arg(),
        h,
        w,
        cn,
        bg.x,
        bg.y,
        bg.z,
        composite,
    );
    kernels::split_partials_kernel::launch::<f32>(
        &client,
        cube_count_3d(3, h, w),
        dim,
        sums.into_tensor_arg(),
        gt_packed.clone().into_tensor_arg(),
        dl_dpartials.clone().into_tensor_arg(),
        parts.clone().into_tensor_arg(),
        h,
        w,
        rgb_weight,
        bg.x,
        bg.y,
        bg.z,
        composite,
        cfg.mask,
    );
    kernels::split_rows2_kernel::launch::<f32>(
        &client,
        cube_count_3d(3, h, w),
        dim,
        parts.into_tensor_arg(),
        blurred.clone().into_tensor_arg(),
        h,
        w,
    );
    kernels::split_final_kernel::launch::<f32>(
        &client,
        cube_count_3d(cn, h, w),
        dim,
        pred.into_tensor_arg(),
        gt_packed.into_tensor_arg(),
        dl_dpartials.into_tensor_arg(),
        blurred.into_tensor_arg(),
        dl_dpred.clone().into_tensor_arg(),
        h,
        w,
        cn,
        cfg.l1_weight,
        cfg.ssim_weight,
        rgb_weight,
        alpha_weight,
        bg.x,
        bg.y,
        bg.z,
        composite,
        cfg.mask,
        alpha_match,
    );
    dl_dpred
}

'''

swap("fn launch_unpack_gt_rgb(", HOST + "fn launch_unpack_gt_rgb(")
lib.write_text(s)

TEST = r'''//! (Hand Tracker's patch, .github/brush-split-ssim.py) The four-pass backward pass gives Brush's own kernel's
//! gradients: odd-sized images, each of the loss's options.

use brush_loss::{ImageLossConfig, image_loss, use_tiled_backward};
use burn::tensor::{Device, Int, Tensor, TensorData};
use glam::Vec3;

fn pattern(n: usize, scale: u32, offset: u32) -> Vec<u8> {
    (0..n).map(|i| ((i as u32 * scale + offset) % 251) as u8).collect()
}

async fn gradient(
    device: &Device,
    h: usize,
    w: usize,
    cn: usize,
    cfg: ImageLossConfig,
    tiled: bool,
) -> (f32, Vec<f32>) {
    let a = pattern(h * w * cn, 5, 1);
    let b = pattern(h * w * 4, 7, 11);
    let values: Vec<f32> = a.iter().map(|&v| v as f32 / 255.0).collect();
    let pred = Tensor::<1>::from_floats(values.as_slice(), device)
        .reshape([h, w, cn])
        .require_grad();
    let (pixels, _) = b.as_chunks::<4>();
    let packed: Vec<i32> = pixels.iter().map(|&p| u32::from_le_bytes(p) as i32).collect();
    let gt: Tensor<2, Int> = Tensor::from_data(TensorData::new(packed, [h, w]), device);
    use_tiled_backward(tiled);
    let loss = image_loss(pred.clone(), gt, cfg);
    let value: Vec<f32> = loss
        .clone()
        .into_data_async()
        .await
        .expect("readback")
        .try_to_vec()
        .expect("vec");
    let grads = loss.backward();
    let g = pred.grad(&grads).expect("a gradient");
    (value[0], g.into_data_async().await.expect("readback").try_to_vec().expect("vec"))
}

#[tokio::test]
async fn split_backward_matches_tiled() {
    let device = Device::from(brush_cube::test_helpers::test_device().await).autodiff();
    let plain = ImageLossConfig {
        l1_weight: 0.8,
        ssim_weight: -0.2,
        composite_bg: None,
        mask: false,
        alpha_weight: 0.0,
    };
    let cases = [
        ("plain", plain, 3),
        ("ssim only", ImageLossConfig { l1_weight: 0.0, ssim_weight: 1.0, ..plain }, 3),
        ("composited", ImageLossConfig { composite_bg: Some(Vec3::new(0.3, 0.5, 0.7)), ..plain }, 3),
        ("masked", ImageLossConfig { mask: true, ..plain }, 3),
        (
            "alpha matched + composited + masked",
            ImageLossConfig {
                composite_bg: Some(Vec3::new(0.9, 0.1, 0.4)),
                mask: true,
                alpha_weight: 0.1,
                ..plain
            },
            4,
        ),
        ("4 channels, alpha not matched", plain, 4),
    ];
    let mut worst = 0.0_f32;
    for (h, w) in [(37, 53), (64, 48), (5, 9), (120, 97)] {
        for (name, cfg, cn) in cases {
            let (loss_t, tiled) = gradient(&device, h, w, cn, cfg, true).await;
            let (loss_s, split) = gradient(&device, h, w, cn, cfg, false).await;
            println!("{h}x{w} {name}: loss {loss_t} (Brush's) vs {loss_s}");
            assert!(
                (loss_t - loss_s).abs() <= 1e-5 * loss_t.abs().max(1e-3),
                "{h}x{w} {name}: losses differ, {loss_t} vs {loss_s}"
            );
            assert_eq!(tiled.len(), split.len());
            let scale = tiled.iter().map(|v| v.abs()).fold(0.0_f32, f32::max).max(1e-12);
            let diff = tiled
                .iter()
                .zip(&split)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f32, f32::max);
            println!("{h}x{w} {name}: largest gradient {scale:e}, largest difference {diff:e}");
            assert!(diff <= 1e-4 * scale, "{h}x{w} {name}: differ by {diff:e} (largest {scale:e})");
            assert!(split.iter().all(|v| v.is_finite()));
            worst = worst.max(diff / scale);
        }
    }
    use_tiled_backward(false);
    println!("worst relative difference {worst:e}");
}
'''
(root / "crates/brush-loss/tests/split_backward.rs").write_text(TEST)

print("brush-split-ssim: the loss's backward pass in four plain passes (Brush's own kept for comparing)")
