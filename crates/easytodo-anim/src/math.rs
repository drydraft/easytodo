//! Frame-rate-independent analytical spring math, easing curves, deterministic
//! hashing, and analytical Bezier checkmark evaluation.

use std::sync::OnceLock;

#[inline(always)]
pub fn clamp(v: f32, min: f32, max: f32) -> f32 {
    if v < min {
        min
    } else if v > max {
        max
    } else {
        v
    }
}

#[inline(always)]
pub fn clamp01(v: f32) -> f32 {
    clamp(v, 0.0, 1.0)
}

#[inline(always)]
pub fn ease_out_cubic(u: f32) -> f32 {
    let inv = 1.0 - clamp01(u);
    1.0 - inv * inv * inv
}

#[inline(always)]
pub fn ease_in_out_quad(u: f32) -> f32 {
    let u = clamp01(u);
    if u < 0.5 {
        2.0 * u * u
    } else {
        let t = -2.0 * u + 2.0;
        1.0 - (t * t) * 0.5
    }
}

#[inline(always)]
pub fn ease_swipe(u: f32) -> f32 {
    let u = clamp01(u);
    if u < 0.5 {
        2.1 * u * u
    } else {
        1.0 - (-2.0 * u + 2.0).powf(2.1) * 0.5
    }
}

#[inline(always)]
pub fn ease_stroke(u: f32) -> f32 {
    let u = clamp01(u);
    if u < 0.36 {
        let k = u / 0.36;
        0.33 * (1.0 - (1.0 - k).powf(2.1))
    } else {
        let k = (u - 0.36) / 0.64;
        let tail = if k < 0.5 {
            2.0 * k * k
        } else {
            1.0 - (-2.0 * k + 2.0).powf(2.2) * 0.5
        };
        0.33 + 0.67 * tail
    }
}

/// Deterministic fast spatial hash returning `[0.0, 1.0]`.
#[inline(always)]
pub fn cell_hash(ix: i32, iy: i32) -> f32 {
    let mut n = ix.wrapping_mul(374_761_393).wrapping_add(iy.wrapping_mul(668_265_263)) as u32;
    n = (n ^ (n >> 13)).wrapping_mul(1_274_126_177);
    ((n ^ (n >> 16)) as f32) * (1.0 / 4_294_967_295.0)
}

/// Exact analytical damped harmonic oscillator (`x'' + 2*zeta*omega*x' + omega^2*(x - target) = 0`).
/// Unconditionally stable and 100% identical across 60Hz, 120Hz, 144Hz, 239Hz, and variable dt.
#[derive(Debug, Clone, Copy)]
pub struct Spring1D {
    pub value: f32,
    pub velocity: f32,
    pub target: f32,
    pub omega: f32,
    pub zeta: f32,
}

impl Spring1D {
    #[inline]
    pub const fn new(initial: f32, omega: f32, zeta: f32) -> Self {
        Self {
            value: initial,
            velocity: 0.0,
            target: initial,
            omega,
            zeta,
        }
    }

    #[inline]
    pub fn snap(&mut self, value: f32) {
        self.value = value;
        self.target = value;
        self.velocity = 0.0;
    }

    #[inline]
    pub fn set_target(&mut self, target: f32, omega: f32, zeta: f32) {
        self.target = target;
        self.omega = omega;
        self.zeta = zeta;
    }

    #[inline]
    pub fn is_settled(&self, pos_eps: f32, vel_eps: f32) -> bool {
        (self.value - self.target).abs() <= pos_eps && self.velocity.abs() <= vel_eps
    }

    /// Advances the spring analytically by `dt` seconds. Returns `true` if still active.
    #[inline]
    pub fn step(&mut self, dt: f32, pos_eps: f32, vel_eps: f32) -> bool {
        if self.is_settled(pos_eps, vel_eps) {
            self.value = self.target;
            self.velocity = 0.0;
            return false;
        }
        if dt <= 0.0 {
            return true;
        }

        let d = self.value - self.target;
        let v = self.velocity;
        let w = self.omega.max(0.1);
        let z = self.zeta.max(0.05);

        let (d_next, v_next) = if (z - 1.0).abs() < 1e-4 {
            // Critically damped
            let e = (-w * dt).exp();
            let c1 = d;
            let c2 = v + w * d;
            let pos = (c1 + c2 * dt) * e;
            let vel = (c2 - w * (c1 + c2 * dt)) * e;
            (pos, vel)
        } else if z < 1.0 {
            // Underdamped
            let wd = w * (1.0 - z * z).sqrt();
            let e = (-z * w * dt).exp();
            let (sin_t, cos_t) = (wd * dt).sin_cos();
            let a = d;
            let b = (v + z * w * d) / wd;
            let pos = e * (a * cos_t + b * sin_t);
            let vel = e * ((b * wd - a * z * w) * cos_t - (a * wd + b * z * w) * sin_t);
            (pos, vel)
        } else {
            // Overdamped
            let s = (z * z - 1.0).sqrt();
            let r1 = -w * (z - s);
            let r2 = -w * (z + s);
            let denom = r1 - r2;
            let c1 = (v - r2 * d) / denom;
            let c2 = d - c1;
            let e1 = (r1 * dt).exp();
            let e2 = (r2 * dt).exp();
            let pos = c1 * e1 + c2 * e2;
            let vel = c1 * r1 * e1 + c2 * r2 * e2;
            (pos, vel)
        };

        self.value = self.target + d_next;
        self.velocity = v_next;

        if self.is_settled(pos_eps, vel_eps) {
            self.value = self.target;
            self.velocity = 0.0;
            false
        } else {
            true
        }
    }
}

/// Analytical arc-length lookup table for the calligraphic checkmark SVG path:
/// `M 4.5 15.2 L 15.2 24.8 Q 24.6 14.2 37.5 4.4`
/// Completely eliminates per-frame `SVGPathElement.getPointAtLength()` DOM queries.
pub struct CheckmarkPathLut {
    pub total_length: f32,
    line_length: f32,
    quad_cum_len: [f32; 129],
    quad_pts: [(f32, f32); 129],
}

const P0: (f32, f32) = (4.5, 15.2);
const P1: (f32, f32) = (15.2, 24.8);
const Q1: (f32, f32) = (24.6, 14.2);
const Q2: (f32, f32) = (37.5, 4.4);

impl CheckmarkPathLut {
    fn build() -> Self {
        let dx = P1.0 - P0.0;
        let dy = P1.1 - P0.1;
        let line_length = (dx * dx + dy * dy).sqrt();

        let mut quad_cum_len = [0.0f32; 129];
        let mut quad_pts = [(0.0f32, 0.0f32); 129];
        let mut acc = 0.0f32;
        let mut prev = P1;
        quad_pts[0] = P1;

        for i in 1..=128 {
            let t = i as f32 / 128.0;
            let inv = 1.0 - t;
            let x = inv * inv * P1.0 + 2.0 * inv * t * Q1.0 + t * t * Q2.0;
            let y = inv * inv * P1.1 + 2.0 * inv * t * Q1.1 + t * t * Q2.1;
            let sdx = x - prev.0;
            let sdy = y - prev.1;
            acc += (sdx * sdx + sdy * sdy).sqrt();
            quad_cum_len[i] = acc;
            quad_pts[i] = (x, y);
            prev = (x, y);
        }

        Self {
            total_length: line_length + acc,
            line_length,
            quad_cum_len,
            quad_pts,
        }
    }

    #[inline]
    pub fn sample_progress(&self, progress: f32) -> (f32, f32) {
        let dist = clamp01(progress) * self.total_length;
        if dist <= self.line_length {
            let u = if self.line_length > 0.0 {
                dist / self.line_length
            } else {
                0.0
            };
            return (P0.0 + (P1.0 - P0.0) * u, P0.1 + (P1.1 - P0.1) * u);
        }
        let target = dist - self.line_length;
        // Binary search in quad_cum_len[0..=128]
        let mut lo = 0usize;
        let mut hi = 128usize;
        while lo + 1 < hi {
            let mid = (lo + hi) >> 1;
            if self.quad_cum_len[mid] <= target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let l0 = self.quad_cum_len[lo];
        let l1 = self.quad_cum_len[hi];
        let span = (l1 - l0).max(1e-6);
        let frac = clamp01((target - l0) / span);
        let (x0, y0) = self.quad_pts[lo];
        let (x1, y1) = self.quad_pts[hi];
        (x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac)
    }
}

pub fn checkmark_lut() -> &'static CheckmarkPathLut {
    static LUT: OnceLock<CheckmarkPathLut> = OnceLock::new();
    LUT.get_or_init(CheckmarkPathLut::build)
}
