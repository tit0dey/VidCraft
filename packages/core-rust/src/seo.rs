//! 100-point SEO audit.
//!
//! The audit is deliberately opinionated and fully deterministic: every point
//! is traceable to a rule in this file, so creators see *why* they scored what
//! they scored. Weights: title 25, description 20, tags 15, thumbnail 15,
//! engagement 15, metadata hygiene 10.

use crate::metrics::{clamp, engagement_rate, engagement_score, round_to};
use crate::{grade, ScorePart, Tip};

const POWER_WORDS: &[&str] = &[
    "secret",
    "proven",
    "ultimate",
    "free",
    "fast",
    "easy",
    "best",
    "new",
    "how",
    "why",
    "stop",
    "never",
    "instantly",
    "actually",
    "finally",
    "nobody",
    "mistake",
    "truth",
    "real",
    "complete",
    "beginner",
    "expert",
    "cheap",
    "simple",
    "honest",
];

const CTA_WORDS: &[&str] = &[
    "subscribe",
    "comment",
    "like",
    "follow",
    "download",
    "watch",
    "join",
    "share",
    "visit",
    "grab",
    "get",
    "learn",
    "try",
    "start",
];

/// Everything the audit needs about one video.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SeoInput {
    /// Primary target keyword (empty when the creator has not picked one).
    pub keyword: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    /// Thumbnail score (0-100) from [`crate::thumbnail`].
    pub thumbnail_score: f64,
    pub likes: u64,
    pub comments: u64,
    pub views: u64,
    pub duration_seconds: u32,
    pub is_short: bool,
}

/// Result of a full audit.
#[derive(Debug, Clone, PartialEq)]
pub struct SeoAudit {
    pub total: f64,
    pub grade: &'static str,
    pub parts: Vec<ScorePart>,
    pub tips: Vec<Tip>,
}

fn char_len(s: &str) -> usize {
    s.chars().count()
}

fn first_n_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn has_digit(s: &str) -> bool {
    s.chars().any(|c| c.is_ascii_digit())
}

fn contains_ci(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

/// Parses a leading `mm:ss` (or `m:ss`) chapter marker into total seconds.
fn parse_timestamp_marker(s: &str) -> Option<u32> {
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0usize;
    let mut minutes = 0u32;
    while i < chars.len() && i < 2 && chars[i].is_ascii_digit() {
        minutes = minutes * 10 + chars[i].to_digit(10)?;
        i += 1;
    }
    if i == 0 || i >= chars.len() || chars[i] != ':' {
        return None;
    }
    if i + 2 >= chars.len() {
        return None;
    }
    let s1 = chars[i + 1].to_digit(10)?;
    let s2 = chars[i + 2].to_digit(10)?;
    if s1 > 5 {
        return None;
    }
    Some(minutes * 60 + s1 * 10 + s2)
}

/// Chapter/timestamp component, max 3 points.
pub fn chapters_score(description: &str) -> f64 {
    let mut count = 0u32;
    let mut first_is_zero = false;
    let mut seen_first = false;
    for line in description.lines() {
        let l = line.trim_start();
        if let Some(seconds) = parse_timestamp_marker(l) {
            if !seen_first {
                first_is_zero = seconds == 0;
                seen_first = true;
            }
            count += 1;
        }
    }
    if count >= 3 && first_is_zero {
        3.0
    } else if count >= 3 {
        2.0
    } else if count >= 1 {
        1.0
    } else {
        0.0
    }
}

/// Extracts unique lower-cased hashtags from a description, in first-seen order.
pub fn extract_hashtags(description: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for token in description.split_whitespace() {
        if let Some(rest) = token.strip_prefix('#') {
            let tag: String = rest
                .chars()
                .take_while(|c| c.is_alphanumeric() || *c == '_')
                .collect();
            let tag = tag.to_lowercase();
            if !tag.is_empty() && !out.contains(&tag) {
                out.push(tag);
            }
        }
    }
    out
}

/// Title component, max 25 points.
pub fn title_score(input: &SeoInput) -> f64 {
    let title = input.title.trim();
    if title.is_empty() {
        return 0.0;
    }
    let len = char_len(title) as f64;
    let len_pts = if (40.0..=70.0).contains(&len) {
        10.0
    } else if len > 70.0 && len < 100.0 {
        10.0 - (len - 70.0) / 30.0 * 6.0
    } else if len >= 100.0 {
        1.0
    } else if len >= 25.0 {
        7.0
    } else if len >= 15.0 {
        4.0
    } else {
        1.0
    };

    let kw = input.keyword.trim().to_lowercase();
    let lower = title.to_lowercase();
    let kw_pts = if kw.is_empty() {
        3.0
    } else if first_n_chars(&lower, 30).contains(&kw) {
        5.0
    } else if lower.contains(&kw) {
        3.0
    } else {
        0.0
    };

    let number_pts = if has_digit(title) { 3.0 } else { 0.0 };
    let power_pts = if POWER_WORDS.iter().any(|w| lower.contains(w)) {
        4.0
    } else {
        0.0
    };

    let shouting = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| {
            w.chars().filter(|c| c.is_alphabetic()).count() >= 4
                && w.chars().all(|c| !c.is_lowercase())
        })
        .count();
    let punctuation_excess = title.matches('!').count() > 1 || title.matches('?').count() > 1;
    let hygiene_pts = if shouting > 0 || punctuation_excess {
        0.0
    } else {
        3.0
    };

    round_to(len_pts + kw_pts + number_pts + power_pts + hygiene_pts, 2)
}

/// Description component, max 20 points.
pub fn description_score(input: &SeoInput) -> f64 {
    let desc = input.description.trim();
    if desc.is_empty() {
        return 0.0;
    }
    let len = char_len(desc) as f64;
    let len_pts = if len >= 250.0 {
        8.0
    } else if len >= 100.0 {
        5.0
    } else if len >= 1.0 {
        2.0
    } else {
        0.0
    };

    let kw = input.keyword.trim().to_lowercase();
    let lower = desc.to_lowercase();
    let kw_pts = if kw.is_empty() || first_n_chars(&lower, 150).contains(&kw) {
        4.0
    } else {
        0.0
    };

    let chapter_pts = chapters_score(desc);
    let link_pts = if lower.contains("http://") || lower.contains("https://") {
        2.0
    } else {
        0.0
    };
    let cta_pts = if CTA_WORDS.iter().any(|w| lower.contains(w)) {
        3.0
    } else {
        0.0
    };

    round_to(len_pts + kw_pts + chapter_pts + link_pts + cta_pts, 2)
}

/// Tag component, max 15 points.
pub fn tags_score(tags: &[String]) -> f64 {
    let cleaned: Vec<String> = tags
        .iter()
        .map(|t| t.trim().to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    let n = cleaned.len();

    let count_pts = if n == 0 {
        0.0
    } else if (8..=15).contains(&n) {
        7.0
    } else if (5..=7).contains(&n) {
        5.0
    } else if (16..=25).contains(&n) {
        5.0
    } else if n <= 4 {
        3.0
    } else {
        2.0
    };

    let mut total_chars = 0usize;
    for t in &cleaned {
        total_chars += char_len(t);
    }
    let len_pts = if total_chars <= 480 { 3.0 } else { 1.0 };

    let has_single = cleaned
        .iter()
        .any(|t| t.split_whitespace().count() == 1 && char_len(t) >= 3);
    let has_multi = cleaned.iter().any(|t| t.split_whitespace().count() >= 3);
    let mix_pts = if n == 0 {
        0.0
    } else if has_single && has_multi {
        3.0
    } else if has_single || has_multi {
        2.0
    } else {
        0.0
    };

    let mut unique: Vec<&String> = Vec::new();
    for t in &cleaned {
        if !unique.contains(&t) {
            unique.push(t);
        }
    }
    let unique_pts = if n == 0 {
        0.0
    } else if unique.len() == n {
        2.0
    } else {
        0.0
    };

    round_to(count_pts + len_pts + mix_pts + unique_pts, 2)
}

/// Metadata hygiene component, max 10 points.
pub fn metadata_score(input: &SeoInput) -> f64 {
    let hashtags = extract_hashtags(&input.description);
    let ht_count = hashtags.len();
    let ht_pts = if (1..=3).contains(&ht_count) {
        3.0
    } else if ht_count > 15 {
        0.0
    } else {
        1.0
    };

    let short_pts = if input.is_short {
        if input.duration_seconds <= 60 {
            3.0
        } else {
            1.0
        }
    } else if input.duration_seconds >= 61 {
        3.0
    } else {
        2.0
    };

    let kw = input.keyword.trim().to_lowercase();
    let kw_ht_pts = if kw.is_empty() {
        1.0
    } else if hashtags.iter().any(|h| h.contains(&kw)) {
        2.0
    } else {
        0.0
    };

    let title_lower = input.title.trim().to_lowercase();
    let desc_lower = input.description.trim().to_lowercase();
    let no_dup_pts = if title_lower.is_empty() {
        1.0
    } else if desc_lower.starts_with(&title_lower) {
        0.0
    } else {
        2.0
    };

    round_to(ht_pts + short_pts + kw_ht_pts + no_dup_pts, 2)
}

fn tip_for(part: &ScorePart) -> Option<Tip> {
    let lost = round_to(part.possible - part.earned, 2);
    if lost < 1.0 {
        return None;
    }
    let (id, message): (&'static str, String) = match part.key {
        "title" => (
            "title",
            format!(
                "Rewrite the title: aim for 40-70 characters, front-load the keyword, add a number and one power word. {} pts available.",
                lost
            ),
        ),
        "description" => (
            "description",
            format!(
                "Expand the description to 250+ characters with the keyword in the first 150, 3+ timestamped chapters, a link and one CTA. {} pts available.",
                lost
            ),
        ),
        "tags" => (
            "tags",
            format!(
                "Use 8-15 unique tags mixing one short head term with two or three long-tail phrases. {} pts available.",
                lost
            ),
        ),
        "thumbnail" => (
            "thumbnail",
            format!(
                "Fix thumbnail legibility: 1280x720, high luminance contrast, at most ~4 dominant colours and 5-25% text coverage. {} pts available.",
                lost
            ),
        ),
        "engagement" => (
            "engagement",
            format!(
                "Lift engagement: ask one specific question in the first 30 seconds and pin a reply-able comment. {} pts available.",
                lost
            ),
        ),
        _ => (
            "metadata",
            format!(
                "Tidy metadata: keep 1-3 hashtags below the description, avoid repeating the title verbatim and match the duration to the format. {} pts available.",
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

/// Runs the full 100-point audit.
pub fn audit(input: &SeoInput) -> SeoAudit {
    let title = title_score(input);
    let description = description_score(input);
    let tags = tags_score(&input.tags);
    let thumbnail = round_to(clamp(input.thumbnail_score, 0.0, 100.0) / 100.0 * 15.0, 2);
    let rate = engagement_rate(input.likes, input.comments, input.views);
    let engagement = round_to(engagement_score(rate) / 100.0 * 15.0, 2);
    let metadata = metadata_score(input);

    let parts = vec![
        ScorePart {
            key: "title",
            label: "Title",
            earned: title,
            possible: 25.0,
        },
        ScorePart {
            key: "description",
            label: "Description",
            earned: description,
            possible: 20.0,
        },
        ScorePart {
            key: "tags",
            label: "Tags",
            earned: tags,
            possible: 15.0,
        },
        ScorePart {
            key: "thumbnail",
            label: "Thumbnail",
            earned: thumbnail,
            possible: 15.0,
        },
        ScorePart {
            key: "engagement",
            label: "Engagement",
            earned: engagement,
            possible: 15.0,
        },
        ScorePart {
            key: "metadata",
            label: "Metadata",
            earned: metadata,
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

    SeoAudit {
        total,
        grade: grade(total),
        parts,
        tips,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strong_input() -> SeoInput {
        SeoInput {
            keyword: "rust gui".to_string(),
            title: "Rust GUI in 2026: 7 Proven Patterns Nobody Tells You".to_string(),
            description:
                "0:00 Intro\n1:24 Layout\n4:10 State\n\nRust GUI deep dive with a complete \
                 walkthrough. Grab the starter repo: https://example.com/repo. Subscribe for more."
                    .to_string(),
            tags: vec![
                "rust".into(),
                "gui".into(),
                "rust gui".into(),
                "rust desktop app tutorial".into(),
                "egui vs iced".into(),
                "tauri desktop app".into(),
                "rust ui framework".into(),
                "native app rust".into(),
                "rust 2026".into(),
            ],
            thumbnail_score: 88.0,
            likes: 4200,
            comments: 380,
            views: 40_000,
            duration_seconds: 612,
            is_short: false,
        }
    }

    #[test]
    fn strong_video_grades_high() {
        let a = audit(&strong_input());
        assert!(a.total >= 85.0, "expected >=85, got {}", a.total);
        assert_eq!(a.parts.len(), 6);
        assert_eq!(a.grade, grade(a.total));
    }

    #[test]
    fn empty_video_grades_low() {
        let a = audit(&SeoInput::default());
        assert!(a.total < 30.0, "expected <30, got {}", a.total);
        assert_eq!(a.grade, "D");
        assert!(!a.tips.is_empty());
    }

    #[test]
    fn chapters_must_start_at_zero() {
        assert_eq!(chapters_score("0:00 a\n1:00 b\n2:00 c"), 3.0);
        assert_eq!(chapters_score("1:00 b\n2:00 c\n3:00 d"), 2.0);
        assert_eq!(chapters_score("0:00 only"), 1.0);
        assert_eq!(chapters_score("no chapters"), 0.0);
    }

    #[test]
    fn timestamp_parser_rejects_bad_minutes() {
        assert_eq!(parse_timestamp_marker("12:34 rest"), Some(754));
        assert_eq!(parse_timestamp_marker("12:99"), None);
        assert_eq!(parse_timestamp_marker("hello"), None);
    }

    #[test]
    fn hashtags_are_unique_and_lowercased() {
        assert_eq!(
            extract_hashtags("#Rust #rust #tauri is great"),
            vec!["rust".to_string(), "tauri".to_string()]
        );
    }

    #[test]
    fn shouting_titles_lose_hygiene() {
        let mut input = strong_input();
        input.title = "RUST GUI IS AMAZING AND FREE 2026 NOW".to_string();
        let with_shouting = title_score(&input);
        input.title = "Rust GUI is amazing and free in 2026 right now".to_string();
        assert!(title_score(&input) > with_shouting);
    }

    #[test]
    fn tags_penalise_duplicates() {
        let dupes = vec!["rust".to_string(), "Rust".to_string()];
        let unique = vec!["rust".to_string(), "gui".to_string()];
        assert!(tags_score(&unique) > tags_score(&dupes));
    }
}
