//! Outlier detection: how far a video over-performs its channel baseline, with
//! a recency weighting so a 2 day old banger outranks a 2 year old one.

use crate::metrics::{clamp, round_to};

/// Multiplier of a video against its channel's median views.
///
/// Returns `0.0` when the baseline is unusable (no prior uploads), because
/// "every first video is an outlier" is noise, not signal.
pub fn outlier_multiplier(views: u64, channel_median_views: f64) -> f64 {
    if !channel_median_views.is_finite() || channel_median_views <= 0.0 {
        return 0.0;
    }
    round_to(views as f64 / channel_median_views, 2)
}

/// Viral tier label for a multiplier.
pub fn viral_tier(multiplier: f64) -> &'static str {
    if !multiplier.is_finite() || multiplier < 1.5 {
        "baseline"
    } else if multiplier < 3.0 {
        "solid"
    } else if multiplier < 6.0 {
        "strong"
    } else if multiplier < 12.0 {
        "viral"
    } else {
        "mega"
    }
}

/// Exponential freshness weight in `(0, 1]` with a 30 day half-life constant.
///
/// `e^(-age/30)`: today = 1.0, 30 days = 0.37, 90 days = 0.05.
pub fn recency_weight(age_days: f64) -> f64 {
    if !age_days.is_finite() {
        return 0.0;
    }
    let age = if age_days < 0.0 { 0.0 } else { age_days };
    round_to(clamp((-age / 30.0).exp(), 0.0, 1.0), 4)
}

/// Recency-weighted outlier score.
///
/// `multiplier * (0.25 + 0.75 * recency_weight)` keeps 25% of the signal for
/// evergreen sleeper hits while still favouring live momentum.
pub fn outlier_score(multiplier: f64, age_days: f64) -> f64 {
    if !multiplier.is_finite() || multiplier <= 0.0 {
        return 0.0;
    }
    round_to(multiplier * (0.25 + 0.75 * recency_weight(age_days)), 2)
}

/// One video's outlier verdict against a channel baseline.
#[derive(Debug, Clone, PartialEq)]
pub struct OutlierVerdict {
    pub multiplier: f64,
    pub tier: &'static str,
    pub score: f64,
    pub is_outlier: bool,
}

/// Full outlier verdict for a single video.
pub fn verdict(views: u64, channel_median_views: f64, age_days: f64) -> OutlierVerdict {
    let multiplier = outlier_multiplier(views, channel_median_views);
    OutlierVerdict {
        multiplier,
        tier: viral_tier(multiplier),
        score: outlier_score(multiplier, age_days),
        is_outlier: multiplier >= 2.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multiplier_needs_a_baseline() {
        assert_eq!(outlier_multiplier(50_000, 10_000.0), 5.0);
        assert_eq!(outlier_multiplier(50_000, 0.0), 0.0);
    }

    #[test]
    fn tiers_step_up() {
        assert_eq!(viral_tier(1.0), "baseline");
        assert_eq!(viral_tier(2.0), "solid");
        assert_eq!(viral_tier(4.0), "strong");
        assert_eq!(viral_tier(9.0), "viral");
        assert_eq!(viral_tier(40.0), "mega");
    }

    #[test]
    fn recency_decays_exponentially() {
        assert_eq!(recency_weight(0.0), 1.0);
        assert_eq!(recency_weight(30.0), 0.3679);
        assert_eq!(recency_weight(-5.0), 1.0);
    }

    #[test]
    fn score_blends_momentum_and_evergreen() {
        assert_eq!(outlier_score(4.0, 0.0), 4.0);
        assert_eq!(
            outlier_score(4.0, 30.0),
            round_to(4.0 * (0.25 + 0.75 * 0.3679), 2)
        );
        assert_eq!(outlier_score(0.0, 1.0), 0.0);
    }

    #[test]
    fn verdict_flags_two_x() {
        let v = verdict(30_000, 10_000.0, 3.0);
        assert_eq!(v.multiplier, 3.0);
        assert_eq!(v.tier, "strong");
        assert!(v.is_outlier);
    }
}
