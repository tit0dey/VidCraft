//! Thumbnail audit: resolution, aspect ratio, luminance contrast, exposure,
//! clutter and text coverage.
//!
//! The browser samples the image on a canvas and hands over aggregate numbers
//! (mean luminance, luminance spread, colour count, edge density, text area).
//! That keeps the heavy pixel work on the GPU/canvas and the *scoring* in one
//! deterministic place that both the extension and the native app share.

use crate::metrics::{clamp, round_to};
use crate::{grade, ScorePart, Tip};

/// Aggregate measurements of a thumbnail.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ThumbInput {
    pub width: u32,
    pub height: u32,
    /// Mean luminance, 0-255.
    pub mean_luma: f64,
    /// Population standard deviation of luminance, 0-255.
    pub luma_stddev: f64,
    /// Distinct quantised colours in the image.
    pub color_count: u32,
    /// Share of neighbouring pixels with a luminance jump > 18, 0-1.
    pub edge_density: f64,
    /// Share of the frame covered by text, 0-1.
    pub text_area_ratio: f64,
}

/// Result of a thumbnail audit.
#[derive(Debug, Clone, PartialEq)]
pub struct ThumbAudit {
    pub total: f64,
    pub grade: &'static str,
    pub parts: Vec<ScorePart>,
    pub tips: Vec<Tip>,
}

/// Luminance statistics derived from a downsampled luminance grid.
#[derive(Debug, Clone, PartialEq)]
pub struct LumaStats {
    pub mean_luma: f64,
    pub luma_stddev: f64,
    pub edge_density: f64,
}

/// Computes mean, population standard deviation and edge density from a
/// row-major luminance grid (values 0-255).
pub fn luma_stats(grid: &[f64], width: usize, height: usize) -> LumaStats {
    if grid.is_empty() || width == 0 || height == 0 || grid.len() < width * height {
        return LumaStats {
            mean_luma: 0.0,
            luma_stddev: 0.0,
            edge_density: 0.0,
        };
    }
    let n = width * height;
    let mut sum = 0.0;
    for value in grid.iter().take(n) {
        sum += *value;
    }
    let mean = sum / n as f64;
    let mut acc = 0.0;
    for value in grid.iter().take(n) {
        let d = value - mean;
        acc += d * d;
    }
    let stddev = (acc / n as f64).sqrt();

    let mut edges = 0u32;
    let mut pairs = 0u32;
    for y in 0..height {
        for x in 0..width {
            let v = grid[y * width + x];
            if x + 1 < width {
                pairs += 1;
                if (grid[y * width + x + 1] - v).abs() > 18.0 {
                    edges += 1;
                }
            }
            if y + 1 < height {
                pairs += 1;
                if (grid[(y + 1) * width + x] - v).abs() > 18.0 {
                    edges += 1;
                }
            }
        }
    }
    let edge_density = if pairs == 0 {
        0.0
    } else {
        edges as f64 / pairs as f64
    };

    LumaStats {
        mean_luma: round_to(mean, 4),
        luma_stddev: round_to(stddev, 4),
        edge_density: round_to(edge_density, 4),
    }
}

/// Resolution component, max 25 points.
pub fn resolution_score(width: u32, height: u32) -> f64 {
    if width >= 1280 && height >= 720 {
        return 25.0;
    }
    let scale = f64::min(width as f64 / 1280.0, height as f64 / 720.0);
    round_to(clamp(scale, 0.0, 1.0) * 25.0, 2)
}

/// Aspect-ratio component, max 15 points (16:9 target).
pub fn aspect_score(width: u32, height: u32) -> f64 {
    if height == 0 {
        return 0.0;
    }
    let ratio = width as f64 / height as f64;
    let target = 16.0 / 9.0;
    let diff = (ratio - target).abs();
    if diff <= 0.02 {
        15.0
    } else if diff <= 0.08 {
        10.0
    } else if diff <= 0.2 {
        5.0
    } else {
        0.0
    }
}

/// Contrast component, max 20 points.
pub fn contrast_score(luma_stddev: f64) -> f64 {
    if !luma_stddev.is_finite() || luma_stddev >= 60.0 {
        return if luma_stddev.is_finite() { 20.0 } else { 2.0 };
    }
    if luma_stddev <= 20.0 {
        return round_to(clamp(luma_stddev / 20.0 * 2.0, 0.0, 2.0), 2);
    }
    round_to(2.0 + (luma_stddev - 20.0) / 40.0 * 18.0, 2)
}

/// Exposure component, max 15 points. Sweet spot is 90-170 mean luminance.
pub fn luminance_score(mean_luma: f64) -> f64 {
    if !mean_luma.is_finite() {
        return 0.0;
    }
    if (90.0..=170.0).contains(&mean_luma) {
        return 15.0;
    }
    let distance = if mean_luma < 90.0 {
        90.0 - mean_luma
    } else {
        mean_luma - 170.0
    };
    round_to(clamp(15.0 - distance * 0.35, 2.0, 15.0), 2)
}

/// Clutter component, max 15 points.
pub fn clutter_score(color_count: u32, edge_density: f64) -> f64 {
    let colors = color_count as f64;
    let color_factor = if colors <= 45.0 {
        1.0
    } else if colors >= 120.0 {
        0.3
    } else {
        1.0 - (colors - 45.0) / 75.0 * 0.7
    };
    let edges = if edge_density.is_finite() {
        clamp(edge_density, 0.0, 1.0)
    } else {
        0.0
    };
    let edge_factor = if edges <= 0.35 {
        1.0
    } else if edges >= 0.85 {
        0.2
    } else {
        1.0 - (edges - 0.35) / 0.5 * 0.8
    };
    round_to(clamp(15.0 * color_factor * edge_factor, 0.0, 15.0), 2)
}

/// Text-coverage component, max 10 points. 5-25% of the frame is ideal.
pub fn text_score(text_area_ratio: f64) -> f64 {
    if !text_area_ratio.is_finite() || text_area_ratio < 0.0 {
        return 0.0;
    }
    let r = text_area_ratio;
    if (0.05..=0.25).contains(&r) {
        10.0
    } else if r < 0.05 {
        round_to(clamp(r / 0.05 * 10.0, 0.0, 10.0), 2)
    } else if r <= 0.4 {
        round_to(10.0 - (r - 0.25) / 0.15 * 7.0, 2)
    } else {
        0.0
    }
}

fn tip_for(part: &ScorePart) -> Option<Tip> {
    let lost = round_to(part.possible - part.earned, 2);
    if lost < 1.0 {
        return None;
    }
    let (id, message): (&'static str, String) = match part.key {
        "resolution" => (
            "resolution",
            format!(
                "Export at 1280x720 or larger - small thumbnails get softened on mobile feeds. {} pts available.",
                lost
            ),
        ),
        "aspect" => (
            "aspect",
            format!(
                "Crop to 16:9 (1280x720); off-ratio thumbnails are letterboxed or cropped by YouTube. {} pts available.",
                lost
            ),
        ),
        "contrast" => (
            "contrast",
            format!(
                "Raise luminance contrast above 60 between subject and background so the thumbnail reads at 120px wide. {} pts available.",
                lost
            ),
        ),
        "luminance" => (
            "luminance",
            format!(
                "Rebalance exposure toward a 90-170 mean luminance - neither muddy nor blown out. {} pts available.",
                lost
            ),
        ),
        "clutter" => (
            "clutter",
            format!(
                "Simplify: keep roughly 4 dominant colours and a calm background so the subject pops. {} pts available.",
                lost
            ),
        ),
        _ => (
            "text",
            format!(
                "Cover 5-25% of the frame with text so it stays legible after YouTube's crop. {} pts available.",
                lost
            ),
        ),
    };
    let severity = if lost >= 5.0 {
        "critical"
    } else if lost >= 2.5 {
        "warning"
    } else {
        "idea"
    };
    Some(Tip {
        id,
        severity,
        message,
        points_available: lost,
    })
}

/// Runs the full 100-point thumbnail audit.
pub fn audit(input: &ThumbInput) -> ThumbAudit {
    let parts = vec![
        ScorePart {
            key: "resolution",
            label: "Resolution",
            earned: resolution_score(input.width, input.height),
            possible: 25.0,
        },
        ScorePart {
            key: "aspect",
            label: "Aspect ratio",
            earned: aspect_score(input.width, input.height),
            possible: 15.0,
        },
        ScorePart {
            key: "contrast",
            label: "Contrast",
            earned: contrast_score(input.luma_stddev),
            possible: 20.0,
        },
        ScorePart {
            key: "luminance",
            label: "Exposure",
            earned: luminance_score(input.mean_luma),
            possible: 15.0,
        },
        ScorePart {
            key: "clutter",
            label: "Clarity",
            earned: clutter_score(input.color_count, input.edge_density),
            possible: 15.0,
        },
        ScorePart {
            key: "text",
            label: "Text coverage",
            earned: text_score(input.text_area_ratio),
            possible: 10.0,
        },
    ];

    let mut total = 0.0;
    let mut tips: Vec<Tip> = Vec::new();
    for part in &parts {
        total += part.earned;
        if let Some(tip) = tip_for(part) {
            tips.push(tip);
        }
    }
    let total = round_to(total, 2);
    tips.sort_by(|a, b| {
        b.points_available
            .partial_cmp(&a.points_available)
            .unwrap_or(core::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(b.id))
    });

    ThumbAudit {
        total,
        grade: grade(total),
        parts,
        tips,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crisp() -> ThumbInput {
        ThumbInput {
            width: 1280,
            height: 720,
            mean_luma: 128.0,
            luma_stddev: 72.0,
            color_count: 24,
            edge_density: 0.2,
            text_area_ratio: 0.12,
        }
    }

    #[test]
    fn crisp_thumbnail_scores_high() {
        let a = audit(&crisp());
        assert_eq!(a.parts.len(), 6);
        assert!(a.total >= 95.0, "got {}", a.total);
        assert!(a.tips.is_empty());
        assert_eq!(a.grade, "S");
    }

    #[test]
    fn tiny_blurry_thumbnail_scores_low() {
        let a = audit(&ThumbInput {
            width: 320,
            height: 240,
            mean_luma: 12.0,
            luma_stddev: 6.0,
            color_count: 300,
            edge_density: 0.95,
            text_area_ratio: 0.8,
        });
        assert!(a.total < 25.0, "got {}", a.total);
        assert_eq!(a.grade, "D");
        assert!(!a.tips.is_empty());
    }

    #[test]
    fn resolution_scales_linearly_below_target() {
        assert_eq!(resolution_score(1280, 720), 25.0);
        assert_eq!(resolution_score(1920, 1080), 25.0);
        assert_eq!(resolution_score(640, 360), 12.5);
        assert_eq!(resolution_score(0, 0), 0.0);
    }

    #[test]
    fn aspect_tolerates_rounding() {
        assert_eq!(aspect_score(1280, 720), 15.0);
        assert_eq!(aspect_score(1200, 675), 15.0);
        assert_eq!(aspect_score(640, 480), 0.0);
        assert_eq!(aspect_score(0, 0), 0.0);
    }

    #[test]
    fn luma_stats_are_deterministic() {
        let grid = [0.0, 0.0, 100.0, 100.0];
        let s = luma_stats(&grid, 2, 2);
        assert_eq!(s.mean_luma, 50.0);
        assert_eq!(s.luma_stddev, 50.0);
        assert_eq!(s.edge_density, 0.5);
    }

    #[test]
    fn luma_stats_guard_empty_grid() {
        let s = luma_stats(&[], 0, 0);
        assert_eq!(s.mean_luma, 0.0);
        assert_eq!(s.edge_density, 0.0);
    }

    #[test]
    fn clutter_penalises_noise() {
        assert_eq!(clutter_score(24, 0.2), 15.0);
        assert!(clutter_score(200, 0.9) < 2.0);
    }

    #[test]
    fn text_sweet_spot() {
        assert_eq!(text_score(0.12), 10.0);
        assert!(text_score(0.0) < 3.0);
        assert_eq!(text_score(0.6), 0.0);
    }
}
