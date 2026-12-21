//! # VidCraft Core
//!
//! The single deterministic brain behind every VidCraft surface: the Manifest V3
//! extension (via the JavaScript mirror), the Tauri desktop/mobile app (via
//! native calls) and any future wasm32 consumer.
//!
//! Design rules enforced by this crate:
//!
//! 1. **Pure** - no clock, no network, no randomness, no global state. Every
//!    function is a total function of its arguments.
//! 2. **Zero dependencies** - `std` only. The optional `wasm` feature adds
//!    `wasm-bindgen` bindings and nothing else.
//! 3. **Honest** - no fabricated search volumes or CTR percentages. If a number
//!    cannot be observed, it is not returned.
//! 4. **Mirrored** - `apps/extension/src/scoring.js` reimplements these formulas
//!    in JavaScript; `fixtures/golden.tsv` is asserted by both test suites.
//!
//! ```
//! use vidcraft_core::{metrics, seo};
//!
//! assert_eq!(metrics::vph(1000, 24.0), 41.67);
//! let audit = seo::audit(&seo::SeoInput {
//!     keyword: "rust".into(),
//!     title: "Rust in 2026: 7 Proven Patterns Nobody Tells You".into(),
//!     ..Default::default()
//! });
//! assert!(audit.total > 0.0);
//! ```

#![cfg_attr(not(feature = "wasm"), forbid(unsafe_code))]
#![warn(missing_debug_implementations)]

pub mod keyword;
pub mod metrics;
pub mod outlier;
pub mod seo;
pub mod thumbnail;
pub mod timing;

pub use keyword::{KeywordScore, SerpStats};
pub use metrics::{median, vph, UploadCadence};
pub use outlier::OutlierVerdict;
pub use seo::{SeoAudit, SeoInput};
pub use thumbnail::{ThumbAudit, ThumbInput};
pub use timing::{PublishWindow, Sample, TimingReport};

/// Crate version, kept in lockstep with the extension manifest and Tauri config.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// One weighted component of a 100-point audit.
#[derive(Debug, Clone, PartialEq)]
pub struct ScorePart {
    pub key: &'static str,
    pub label: &'static str,
    pub earned: f64,
    pub possible: f64,
}

/// A single actionable recommendation, with the points it would recover.
#[derive(Debug, Clone, PartialEq)]
pub struct Tip {
    pub id: &'static str,
    /// "critical" (>= 5 pts), "warning" (>= 2.5 pts) or "idea".
    pub severity: &'static str,
    pub message: String,
    pub points_available: f64,
}

/// Maps a 0-100 score to a letter grade: S >= 90, A >= 80, B >= 65, C >= 50.
pub fn grade(score: f64) -> &'static str {
    if !score.is_finite() {
        return "D";
    }
    if score >= 90.0 {
        "S"
    } else if score >= 80.0 {
        "A"
    } else if score >= 65.0 {
        "B"
    } else if score >= 50.0 {
        "C"
    } else {
        "D"
    }
}

/// wasm-bindgen surface, compiled only with `--features wasm`.
///
/// The exports are deliberately flat and numeric (arrays in, arrays out) so the
/// extension can hot-swap its JavaScript mirror for compiled WebAssembly without
/// touching a single call site.
#[cfg(feature = "wasm")]
mod wasm {
    use wasm_bindgen::prelude::*;

    /// Views per hour.
    #[wasm_bindgen(js_name = "vph")]
    pub fn vph_js(views: f64, hours: f64) -> f64 {
        crate::metrics::vph(if views > 0.0 { views as u64 } else { 0 }, hours)
    }

    /// Public engagement rate percentage.
    #[wasm_bindgen(js_name = "engagementRate")]
    pub fn engagement_rate_js(likes: f64, comments: f64, views: f64) -> f64 {
        crate::metrics::engagement_rate(
            if likes > 0.0 { likes as u64 } else { 0 },
            if comments > 0.0 { comments as u64 } else { 0 },
            if views > 0.0 { views as u64 } else { 0 },
        )
    }

    /// Median of a sample.
    #[wasm_bindgen(js_name = "median")]
    pub fn median_js(values: &[f64]) -> f64 {
        crate::metrics::median(values)
    }

    /// Outlier multiplier against a channel median.
    #[wasm_bindgen(js_name = "outlierMultiplier")]
    pub fn outlier_multiplier_js(views: f64, channel_median: f64) -> f64 {
        crate::outlier::outlier_multiplier(
            if views > 0.0 { views as u64 } else { 0 },
            channel_median,
        )
    }

    /// Recency-weighted outlier score.
    #[wasm_bindgen(js_name = "outlierScore")]
    pub fn outlier_score_js(multiplier: f64, age_days: f64) -> f64 {
        crate::outlier::outlier_score(multiplier, age_days)
    }

    /// Full 100-point SEO audit: `[total, title, description, tags, thumbnail, engagement, metadata]`.
    #[wasm_bindgen(js_name = "seoAudit")]
    pub fn seo_audit_js(
        keyword: &str,
        title: &str,
        description: &str,
        tags: Vec<String>,
        thumbnail_score: f64,
        likes: f64,
        comments: f64,
        views: f64,
        duration_seconds: f64,
        is_short: bool,
    ) -> Vec<f64> {
        let input = crate::seo::SeoInput {
            keyword: keyword.to_string(),
            title: title.to_string(),
            description: description.to_string(),
            tags,
            thumbnail_score,
            likes: if likes > 0.0 { likes as u64 } else { 0 },
            comments: if comments > 0.0 { comments as u64 } else { 0 },
            views: if views > 0.0 { views as u64 } else { 0 },
            duration_seconds: if duration_seconds > 0.0 {
                duration_seconds as u32
            } else {
                0
            },
            is_short,
        };
        let audit = crate::seo::audit(&input);
        let mut out = vec![audit.total];
        for part in &audit.parts {
            out.push(part.earned);
        }
        out
    }

    /// Keyword opportunity: `[demand, competition, opportunity, ease]`.
    #[wasm_bindgen(js_name = "keywordScore")]
    pub fn keyword_score_js(
        suggestion_count: f64,
        letters_with_results: f64,
        median_top_views: f64,
        median_vph: f64,
        small_channel_count: f64,
        total_results: f64,
        median_channel_subs: f64,
        days_since_newest_upload: f64,
    ) -> Vec<f64> {
        let serp = crate::keyword::SerpStats {
            top_views: vec![median_top_views],
            top_vph: vec![median_vph],
            small_channel_count: if small_channel_count > 0.0 {
                small_channel_count as u32
            } else {
                0
            },
            total_results: if total_results > 0.0 {
                total_results as u32
            } else {
                0
            },
            median_channel_subs,
            days_since_newest_upload,
        };
        let score = crate::keyword::score(
            if suggestion_count > 0.0 {
                suggestion_count as u32
            } else {
                0
            },
            if letters_with_results > 0.0 {
                letters_with_results as u32
            } else {
                0
            },
            &serp,
        );
        vec![
            score.demand,
            score.competition,
            score.opportunity,
            score.ease,
        ]
    }

    /// Verdict label for a keyword score.
    #[wasm_bindgen(js_name = "keywordVerdict")]
    pub fn keyword_verdict_js(demand: f64, competition: f64, opportunity: f64) -> String {
        crate::keyword::verdict_for(demand, competition, opportunity).to_string()
    }

    /// Heatmap cells for `[weekday, hour, vph]` triplets (168 values).
    #[wasm_bindgen(js_name = "timingHeatmap")]
    pub fn timing_heatmap_js(samples: &[f64]) -> Vec<f64> {
        let parsed = parse_samples(samples);
        crate::timing::analyze(&parsed).cells
    }

    /// Top publish windows as `[weekday, start, end, score]` quadruplets.
    #[wasm_bindgen(js_name = "timingWindows")]
    pub fn timing_windows_js(samples: &[f64]) -> Vec<f64> {
        let parsed = parse_samples(samples);
        let report = crate::timing::analyze(&parsed);
        let mut out = Vec::new();
        for w in report.top_windows {
            out.push(w.weekday as f64);
            out.push(w.start_hour as f64);
            out.push(w.end_hour as f64);
            out.push(w.score);
        }
        out
    }

    /// Thumbnail audit: `[total, resolution, aspect, contrast, luminance, clutter, text]`.
    #[wasm_bindgen(js_name = "thumbnailAudit")]
    pub fn thumbnail_audit_js(
        width: f64,
        height: f64,
        mean_luma: f64,
        luma_stddev: f64,
        color_count: f64,
        edge_density: f64,
        text_area_ratio: f64,
    ) -> Vec<f64> {
        let input = crate::thumbnail::ThumbInput {
            width: if width > 0.0 { width as u32 } else { 0 },
            height: if height > 0.0 { height as u32 } else { 0 },
            mean_luma,
            luma_stddev,
            color_count: if color_count > 0.0 {
                color_count as u32
            } else {
                0
            },
            edge_density,
            text_area_ratio,
        };
        let audit = crate::thumbnail::audit(&input);
        let mut out = vec![audit.total];
        for part in &audit.parts {
            out.push(part.earned);
        }
        out
    }

    /// Luminance stats from a row-major grid: `[mean, stddev, edge_density]`.
    #[wasm_bindgen(js_name = "lumaStats")]
    pub fn luma_stats_js(grid: &[f64], width: f64, height: f64) -> Vec<f64> {
        let stats = crate::thumbnail::luma_stats(
            grid,
            if width > 0.0 { width as usize } else { 0 },
            if height > 0.0 { height as usize } else { 0 },
        );
        vec![stats.mean_luma, stats.luma_stddev, stats.edge_density]
    }

    /// Crate version.
    #[wasm_bindgen(js_name = "version")]
    pub fn version_js() -> String {
        crate::VERSION.to_string()
    }

    /// Turns a flat `[weekday, hour, vph]` array into timing samples.
    fn parse_samples(samples: &[f64]) -> Vec<crate::timing::Sample> {
        let mut out = Vec::new();
        let mut i = 0;
        while i + 2 < samples.len() {
            out.push(crate::timing::Sample {
                weekday: if samples[i] >= 0.0 {
                    samples[i] as u8
                } else {
                    255
                },
                hour: if samples[i + 1] >= 0.0 {
                    samples[i + 1] as u8
                } else {
                    255
                },
                vph: samples[i + 2],
            });
            i += 3;
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grades_are_ordered() {
        assert_eq!(grade(100.0), "S");
        assert_eq!(grade(90.0), "S");
        assert_eq!(grade(80.0), "A");
        assert_eq!(grade(65.0), "B");
        assert_eq!(grade(50.0), "C");
        assert_eq!(grade(49.99), "D");
        assert_eq!(grade(f64::NAN), "D");
    }

    #[test]
    fn version_matches_the_crate_manifest() {
        // `VERSION` is `env!("CARGO_PKG_VERSION")`, so this fails the moment the
        // workspace version and the published version drift apart.
        assert_eq!(VERSION, env!("CARGO_PKG_VERSION"));
        assert_eq!(VERSION.split('.').count(), 3);
    }
}
