//! Demand vs. competition opportunity engine.
//!
//! YouTube does not expose a global monthly search volume for any keyword, so
//! VidCraft refuses to invent one. Instead we measure four *observable* signals
//! and combine them into a 0-100 demand index, then weigh that against what the
//! live SERP actually shows:
//!
//! * autocomplete breadth  - how many of the 26 A-Z expansions return results
//! * autocomplete depth    - how many unique phrases YouTube suggests at all
//! * SERP demand           - median views of the ranking videos
//! * SERP freshness        - days since the newest ranking upload
//!
//! Competition is measured from the same top-20 SERP: median views, median VPH,
//! the share of small channels ranking, and median channel authority.

use crate::metrics::{clamp, round_to};

/// What the top-20 search results look like for a keyword.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SerpStats {
    /// Views for each ranking video (top 20 is plenty).
    pub top_views: Vec<f64>,
    /// Views-per-hour for each ranking video.
    pub top_vph: Vec<f64>,
    /// How many ranking videos came from channels with < 50k subscribers.
    pub small_channel_count: u32,
    /// How many videos the SERP returned.
    pub total_results: u32,
    /// Median subscriber count of the ranking channels.
    pub median_channel_subs: f64,
    /// Days since the newest ranking video was published.
    pub days_since_newest_upload: f64,
}

/// Single dimension that contributed to the demand index.
#[derive(Debug, Clone, PartialEq)]
pub struct Signal {
    pub key: &'static str,
    pub value: f64,
    pub weight: f64,
}

/// Full opportunity report for one keyword.
#[derive(Debug, Clone, PartialEq)]
pub struct KeywordScore {
    /// 0-100 observed demand index (never a fabricated volume).
    pub demand: f64,
    /// 0-100 competition pressure (higher = harder to rank).
    pub competition: f64,
    /// 0-100 opportunity score (geometric mean of demand and ease).
    pub opportunity: f64,
    /// 0-100 ease score (`100 - competition`).
    pub ease: f64,
    /// "Goldmine" | "Worth Targeting" | "Crowded" | "Avoid"
    pub verdict: &'static str,
}

/// Human label for an opportunity score.
pub fn verdict_for(demand: f64, competition: f64, opportunity: f64) -> &'static str {
    if opportunity >= 65.0 && demand >= 45.0 && competition <= 60.0 {
        "Goldmine"
    } else if opportunity >= 45.0 {
        "Worth Targeting"
    } else if opportunity >= 25.0 {
        "Crowded"
    } else {
        "Avoid"
    }
}

fn log_scale(value: f64, ceiling: f64) -> f64 {
    let v = if value.is_finite() && value > 0.0 {
        value
    } else {
        0.0
    };
    if ceiling <= 0.0 {
        return 0.0;
    }
    clamp((1.0 + v).log10() / (1.0 + ceiling).log10(), 0.0, 1.0)
}

/// Scores a keyword from autocomplete breadth plus live SERP statistics.
pub fn score(suggestion_count: u32, letters_with_results: u32, serp: &SerpStats) -> KeywordScore {
    if suggestion_count == 0 && serp.total_results == 0 && serp.top_views.is_empty() {
        return KeywordScore {
            demand: 0.0,
            competition: 0.0,
            opportunity: 0.0,
            ease: 0.0,
            verdict: "No Data",
        };
    }

    let suggestions = suggestion_count as f64;
    let letters = clamp(letters_with_results as f64, 0.0, 26.0);

    let depth = log_scale(suggestions, 200.0);
    let breadth = letters / 26.0;
    let views = log_scale(crate::metrics::median(&serp.top_views), 1_000_000.0);
    let freshness = clamp(
        (-serp.days_since_newest_upload.max(0.0) / 45.0).exp(),
        0.0,
        1.0,
    );

    let demand_raw = depth * 35.0 + breadth * 25.0 + views * 25.0 + freshness * 15.0;
    let demand = round_to(clamp(demand_raw, 0.0, 100.0), 2);

    let total_results = serp.total_results.max(1) as f64;
    let small_ratio = clamp(serp.small_channel_count as f64 / total_results, 0.0, 1.0);
    let view_pressure = log_scale(crate::metrics::median(&serp.top_views), 1_000_000.0);
    let vph_pressure = log_scale(crate::metrics::median(&serp.top_vph), 500.0);
    let authority = log_scale(serp.median_channel_subs, 1_000_000.0);

    let competition_raw =
        view_pressure * 40.0 + (1.0 - small_ratio) * 30.0 + vph_pressure * 20.0 + authority * 10.0;
    let competition = round_to(clamp(competition_raw, 0.0, 100.0), 2);

    let ease = round_to(clamp(100.0 - competition, 0.0, 100.0), 2);
    // Geometric mean: a keyword only wins when demand *and* headroom are both
    // real. An arithmetic average would let huge-volume/huge-authority terms
    // masquerade as opportunities.
    let opportunity = round_to(clamp((demand * ease).sqrt(), 0.0, 100.0), 2);

    KeywordScore {
        demand,
        competition,
        opportunity,
        ease,
        verdict: verdict_for(demand, competition, opportunity),
    }
}

/// Per-signal breakdown for the UI (demand side).
pub fn signals(suggestion_count: u32, letters_with_results: u32, serp: &SerpStats) -> Vec<Signal> {
    vec![
        Signal {
            key: "autocomplete_depth",
            value: round_to(log_scale(suggestion_count as f64, 200.0) * 100.0, 2),
            weight: 35.0,
        },
        Signal {
            key: "autocomplete_breadth",
            value: round_to(
                clamp(letters_with_results as f64, 0.0, 26.0) / 26.0 * 100.0,
                2,
            ),
            weight: 25.0,
        },
        Signal {
            key: "serp_views",
            value: round_to(
                log_scale(crate::metrics::median(&serp.top_views), 1_000_000.0) * 100.0,
                2,
            ),
            weight: 25.0,
        },
        Signal {
            key: "serp_freshness",
            value: round_to(
                clamp(
                    (-serp.days_since_newest_upload.max(0.0) / 45.0).exp(),
                    0.0,
                    1.0,
                ) * 100.0,
                2,
            ),
            weight: 15.0,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hot_serp() -> SerpStats {
        SerpStats {
            top_views: vec![2_000.0, 4_000.0, 9_000.0, 12_000.0],
            top_vph: vec![5.0, 9.0, 20.0, 30.0],
            small_channel_count: 4,
            total_results: 4,
            median_channel_subs: 2_000.0,
            days_since_newest_upload: 1.0,
        }
    }

    fn brutal_serp() -> SerpStats {
        SerpStats {
            top_views: vec![2_000_000.0, 5_000_000.0, 9_000_000.0],
            top_vph: vec![4_000.0, 9_000.0, 20_000.0],
            small_channel_count: 0,
            total_results: 20,
            median_channel_subs: 8_000_000.0,
            days_since_newest_upload: 400.0,
        }
    }

    #[test]
    fn small_channel_friendly_keyword_is_a_goldmine() {
        let s = score(180, 24, &hot_serp());
        assert_eq!(s.verdict, "Goldmine", "{:?}", s);
        assert!(s.opportunity > 60.0);
        assert!(s.competition < 40.0);
    }

    #[test]
    fn giant_channels_kill_opportunity() {
        let s = score(20, 3, &brutal_serp());
        assert_eq!(s.verdict, "Avoid", "{:?}", s);
        assert!(s.competition > 80.0);
        assert!(s.opportunity < 25.0);
    }

    #[test]
    fn empty_input_is_safe() {
        let s = score(0, 0, &SerpStats::default());
        assert!(s.demand >= 0.0 && s.demand <= 100.0);
        assert!(s.competition >= 0.0 && s.competition <= 100.0);
        assert_eq!(s.verdict, "No Data");
    }

    #[test]
    fn signals_sum_to_demand_weight() {
        let sig = signals(100, 10, &hot_serp());
        assert_eq!(sig.len(), 4);
        let total: f64 = sig.iter().map(|s| s.weight).sum();
        assert_eq!(total, 100.0);
    }

    #[test]
    fn verdict_thresholds_are_ordered() {
        assert_eq!(verdict_for(90.0, 10.0, 81.0), "Goldmine");
        assert_eq!(verdict_for(60.0, 50.0, 50.0), "Worth Targeting");
        assert_eq!(verdict_for(40.0, 70.0, 30.0), "Crowded");
        assert_eq!(verdict_for(10.0, 90.0, 5.0), "Avoid");
    }
}
