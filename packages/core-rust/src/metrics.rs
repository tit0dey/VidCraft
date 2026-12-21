//! Deterministic creator metrics.
//!
//! Every value produced here is a pure function of its inputs: no clock, no
//! randomness, no network. The TypeScript/JavaScript mirror in
//! `apps/extension/src/scoring.js` follows the identical operation order so
//! both engines agree bit-for-bit (enforced by `tests/golden_parity.rs`).

use core::cmp::Ordering;

/// Rounds half away from zero to `places` decimal places.
///
/// Implemented as `floor(|x| * 10^p + 0.5) / 10^p` (sign restored) instead of
/// `f64::round`, because JavaScript has no equivalent of Rust's
/// round-half-away-from-zero and the mirror must match bit for bit.
pub fn round_to(x: f64, places: u32) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    let m = 10f64.powi(places as i32);
    let scaled = x * m;
    let r = if scaled >= 0.0 {
        (scaled + 0.5).floor()
    } else {
        -((-scaled + 0.5).floor())
    };
    r / m
}

/// Clamps `v` into `[lo, hi]`.
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if !v.is_finite() {
        return lo;
    }
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

/// Views per hour since publish.
///
/// A video can never be scored against less than one hour of runtime; that
/// floor stops brand-new uploads from producing astronomical (and meaningless)
/// VPH values in the first minutes after publishing.
pub fn vph(views: u64, hours_since_publish: f64) -> f64 {
    if views == 0 || !hours_since_publish.is_finite() {
        return 0.0;
    }
    let hours = if hours_since_publish < 1.0 {
        1.0
    } else {
        hours_since_publish
    };
    round_to(views as f64 / hours, 2)
}

/// Public engagement rate as a percentage of views.
///
/// `(likes + comments) / views * 100`, clamped to `[0, 100]`.
pub fn engagement_rate(likes: u64, comments: u64, views: u64) -> f64 {
    if views == 0 {
        return 0.0;
    }
    let rate = (likes + comments) as f64 / views as f64 * 100.0;
    round_to(clamp(rate, 0.0, 100.0), 3)
}

/// Comment-weighted engagement rate: comments are the strongest intent signal,
/// so they count double.
pub fn weighted_engagement_rate(likes: u64, comments: u64, views: u64) -> f64 {
    if views == 0 {
        return 0.0;
    }
    let rate = (likes as f64 + comments as f64 * 2.0) / views as f64 * 100.0;
    round_to(clamp(rate, 0.0, 100.0), 3)
}

/// Median of a sample. Non-finite values are ignored; empty yields `0.0`.
pub fn median(values: &[f64]) -> f64 {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| x.is_finite()).collect();
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let n = v.len();
    let m = if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    };
    round_to(m, 4)
}

/// Arithmetic mean. Empty yields `0.0`.
pub fn mean(values: &[f64]) -> f64 {
    let mut sum = 0.0;
    let mut n = 0u32;
    for x in values {
        if x.is_finite() {
            sum += *x;
            n += 1;
        }
    }
    if n == 0 {
        return 0.0;
    }
    round_to(sum / n as f64, 4)
}

/// Population standard deviation.
pub fn stddev(values: &[f64]) -> f64 {
    let finite: Vec<f64> = values.iter().copied().filter(|x| x.is_finite()).collect();
    if finite.len() < 2 {
        return 0.0;
    }
    let mu = {
        let mut s = 0.0;
        for x in &finite {
            s += *x;
        }
        s / finite.len() as f64
    };
    let mut acc = 0.0;
    for x in &finite {
        let d = *x - mu;
        acc += d * d;
    }
    round_to((acc / finite.len() as f64).sqrt(), 4)
}

/// Coefficient of variation (`stddev / mean`), guarded against a zero mean.
pub fn coefficient_of_variation(values: &[f64]) -> f64 {
    let mu = mean(values);
    if mu <= 0.0 {
        return 0.0;
    }
    round_to(stddev(values) / mu, 4)
}

/// Maps an engagement rate onto a saturating 0-100 score.
///
/// `100 * (1 - e^(-rate/4))`: 1% -> 22, 4% -> 63, 8% -> 86, 12% -> 95.
pub fn engagement_score(rate: f64) -> f64 {
    if !rate.is_finite() || rate <= 0.0 {
        return 0.0;
    }
    round_to(clamp(100.0 * (1.0 - (-rate / 4.0).exp()), 0.0, 100.0), 2)
}

/// Upload cadence profile derived from "days since publish" stamps.
#[derive(Debug, Clone, PartialEq)]
pub struct UploadCadence {
    /// Uploads published in the trailing 28 days.
    pub uploads_last_28d: u32,
    /// Median gap between consecutive uploads, in days.
    pub median_gap_days: f64,
    /// `1 - coefficient_of_variation` of the gaps, clamped to `[0, 1]`.
    pub consistency: f64,
    /// Composite 0-100 cadence score (consistency 60%, frequency 40%).
    pub cadence_score: f64,
}

/// Measures publishing rhythm from the ages (in days) of recent uploads.
pub fn upload_cadence(ages_days: &[f64]) -> UploadCadence {
    let mut ages: Vec<f64> = ages_days
        .iter()
        .copied()
        .filter(|x| x.is_finite() && *x >= 0.0)
        .collect();
    ages.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));

    let uploads_last_28d = ages.iter().filter(|x| **x <= 28.0).count() as u32;

    let mut gaps: Vec<f64> = Vec::new();
    for pair in ages.windows(2) {
        gaps.push(pair[1] - pair[0]);
    }

    let median_gap_days = median(&gaps);
    let consistency = if gaps.len() < 2 {
        0.5
    } else {
        let mu = mean(&gaps);
        if mu <= 0.0 {
            1.0
        } else {
            round_to(clamp(1.0 - stddev(&gaps) / mu, 0.0, 1.0), 4)
        }
    };
    let frequency = clamp(uploads_last_28d as f64 / 8.0, 0.0, 1.0);
    let cadence_score = round_to(clamp(consistency * 60.0 + frequency * 40.0, 0.0, 100.0), 2);

    UploadCadence {
        uploads_last_28d,
        median_gap_days,
        consistency,
        cadence_score,
    }
}

/// Percentile (0-100) of `value` within `sample`, using linear interpolation.
pub fn percentile(sample: &[f64], value: f64) -> f64 {
    let mut v: Vec<f64> = sample.iter().copied().filter(|x| x.is_finite()).collect();
    if v.is_empty() {
        return 0.0;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let below = v.iter().filter(|x| **x < value).count();
    let equal = v.iter().filter(|x| **x == value).count();
    round_to(
        clamp(
            (below as f64 + equal as f64 / 2.0) / v.len() as f64 * 100.0,
            0.0,
            100.0,
        ),
        2,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_is_half_away_from_zero() {
        assert_eq!(round_to(2.5, 0), 3.0);
        assert_eq!(round_to(-2.5, 0), -3.0);
        assert_eq!(round_to(1.239, 2), 1.24);
        assert_eq!(round_to(1.004, 2), 1.0);
        assert_eq!(round_to(f64::NAN, 3), 0.0);
    }

    #[test]
    fn vph_has_one_hour_floor() {
        assert_eq!(vph(100, 0.0), 100.0);
        assert_eq!(vph(1000, 24.0), 41.67);
        assert_eq!(vph(0, 10.0), 0.0);
    }

    #[test]
    fn engagement_is_bounded() {
        assert_eq!(engagement_rate(100, 20, 1000), 12.0);
        assert_eq!(engagement_rate(1, 1, 0), 0.0);
        assert_eq!(weighted_engagement_rate(100, 20, 1000), 14.0);
    }

    #[test]
    fn medians_handle_parity_and_noise() {
        assert_eq!(median(&[3.0, 1.0, 2.0]), 2.0);
        assert_eq!(median(&[4.0, 1.0, 2.0, 3.0]), 2.5);
        assert_eq!(median(&[]), 0.0);
        assert_eq!(median(&[f64::NAN, 5.0]), 5.0);
    }

    #[test]
    fn cadence_rewards_rhythm() {
        let steady = upload_cadence(&[1.0, 8.0, 15.0, 22.0]);
        assert_eq!(steady.uploads_last_28d, 4);
        assert_eq!(steady.median_gap_days, 7.0);
        assert_eq!(steady.consistency, 1.0);
        assert_eq!(steady.cadence_score, 80.0);

        let sparse = upload_cadence(&[90.0]);
        assert_eq!(sparse.uploads_last_28d, 0);
        assert_eq!(sparse.median_gap_days, 0.0);
        assert_eq!(sparse.consistency, 0.5);
        assert_eq!(sparse.cadence_score, 30.0);
    }

    #[test]
    fn percentile_is_midpoint_for_ties() {
        assert_eq!(percentile(&[10.0, 20.0, 30.0, 40.0], 30.0), 62.5);
        assert_eq!(percentile(&[], 1.0), 0.0);
    }
}
