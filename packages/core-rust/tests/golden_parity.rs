//! Cross-language parity harness.
//!
//! Reads `fixtures/golden.tsv` - the same file the JavaScript test suite reads -
//! and asserts the Rust core reproduces every expected value. If this test and
//! `apps/extension/test/scoring.test.js` are both green, the native app and the
//! browser extension cannot disagree about a single score.

use vidcraft_core::{keyword, metrics, outlier, seo, thumbnail, timing};

const GOLDEN: &str = include_str!("../fixtures/golden.tsv");

/// Canonical 4-decimal formatting shared with the JavaScript harness.
fn fmt_num(x: f64) -> String {
    if !x.is_finite() || x == 0.0 {
        return "0".to_string();
    }
    let s = format!("{:.4}", x);
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn num(s: &str) -> f64 {
    s.trim()
        .parse::<f64>()
        .unwrap_or_else(|_| panic!("expected a number, got {:?}", s))
}

fn uint(s: &str) -> u64 {
    let v = num(s);
    if v <= 0.0 {
        0
    } else {
        v as u64
    }
}

fn list(s: &str) -> Vec<f64> {
    if s.trim().is_empty() {
        return Vec::new();
    }
    s.split(',').map(num).collect()
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn strings(s: &str) -> Vec<String> {
    if s.trim().is_empty() {
        return Vec::new();
    }
    s.split('|').map(unescape).collect()
}

fn samples(s: &str) -> Vec<timing::Sample> {
    if s.trim().is_empty() {
        return Vec::new();
    }
    s.split(',')
        .map(|triple| {
            let parts: Vec<&str> = triple.split(':').collect();
            assert_eq!(parts.len(), 3, "bad sample triple {:?}", triple);
            timing::Sample {
                weekday: uint(parts[0]) as u8,
                hour: uint(parts[1]) as u8,
                vph: num(parts[2]),
            }
        })
        .collect()
}

fn seo_input(args: &[&str]) -> seo::SeoInput {
    assert_eq!(args.len(), 10, "seo.audit takes 10 arguments");
    seo::SeoInput {
        keyword: unescape(args[0]),
        title: unescape(args[1]),
        description: unescape(args[2]),
        tags: strings(args[3]),
        thumbnail_score: num(args[4]),
        likes: uint(args[5]),
        comments: uint(args[6]),
        views: uint(args[7]),
        duration_seconds: uint(args[8]) as u32,
        is_short: args[9].trim() == "true",
    }
}

/// Runs one fixture case and returns the canonical string outputs.
fn dispatch(name: &str, a: &[&str]) -> Vec<String> {
    match name {
        "metrics.vph" => vec![fmt_num(metrics::vph(uint(a[0]), num(a[1])))],
        "metrics.engagement_rate" => vec![fmt_num(metrics::engagement_rate(
            uint(a[0]),
            uint(a[1]),
            uint(a[2]),
        ))],
        "metrics.weighted_engagement_rate" => vec![fmt_num(metrics::weighted_engagement_rate(
            uint(a[0]),
            uint(a[1]),
            uint(a[2]),
        ))],
        "metrics.median" => vec![fmt_num(metrics::median(&list(a[0])))],
        "metrics.mean" => vec![fmt_num(metrics::mean(&list(a[0])))],
        "metrics.stddev" => vec![fmt_num(metrics::stddev(&list(a[0])))],
        "metrics.percentile" => vec![fmt_num(metrics::percentile(&list(a[0]), num(a[1])))],
        "metrics.engagement_score" => vec![fmt_num(metrics::engagement_score(num(a[0])))],
        "metrics.upload_cadence" => {
            let c = metrics::upload_cadence(&list(a[0]));
            vec![
                c.uploads_last_28d.to_string(),
                fmt_num(c.median_gap_days),
                fmt_num(c.consistency),
                fmt_num(c.cadence_score),
            ]
        }
        "outlier.multiplier" => vec![fmt_num(outlier::outlier_multiplier(uint(a[0]), num(a[1])))],
        "outlier.tier" => vec![outlier::viral_tier(num(a[0])).to_string()],
        "outlier.recency_weight" => vec![fmt_num(outlier::recency_weight(num(a[0])))],
        "outlier.score" => vec![fmt_num(outlier::outlier_score(num(a[0]), num(a[1])))],
        "outlier.verdict" => {
            let v = outlier::verdict(uint(a[0]), num(a[1]), num(a[2]));
            vec![
                fmt_num(v.multiplier),
                v.tier.to_string(),
                fmt_num(v.score),
                if v.is_outlier { "true" } else { "false" }.to_string(),
            ]
        }
        "seo.audit" => {
            let audit = seo::audit(&seo_input(a));
            let mut out = vec![fmt_num(audit.total)];
            for part in &audit.parts {
                out.push(fmt_num(part.earned));
            }
            out.push(audit.grade.to_string());
            out
        }
        "seo.chapters" => vec![fmt_num(seo::chapters_score(&unescape(a[0])))],
        "keyword.score" => {
            let serp = keyword::SerpStats {
                top_views: list(a[2]),
                top_vph: list(a[3]),
                small_channel_count: uint(a[4]) as u32,
                total_results: uint(a[5]) as u32,
                median_channel_subs: num(a[6]),
                days_since_newest_upload: num(a[7]),
            };
            let s = keyword::score(uint(a[0]) as u32, uint(a[1]) as u32, &serp);
            vec![
                fmt_num(s.demand),
                fmt_num(s.competition),
                fmt_num(s.opportunity),
                fmt_num(s.ease),
                s.verdict.to_string(),
            ]
        }
        "timing.windows" => {
            let report = timing::analyze(&samples(a[0]));
            report
                .top_windows
                .iter()
                .map(|w| {
                    format!(
                        "{}:{}:{}:{}",
                        w.weekday,
                        w.start_hour,
                        w.end_hour,
                        fmt_num(w.score)
                    )
                })
                .collect()
        }
        "timing.cells" => {
            let report = timing::analyze(&samples(a[0]));
            let idx = uint(a[1]) as usize;
            vec![fmt_num(report.cells[idx])]
        }
        "thumbnail.audit" => {
            let input = thumbnail::ThumbInput {
                width: uint(a[0]) as u32,
                height: uint(a[1]) as u32,
                mean_luma: num(a[2]),
                luma_stddev: num(a[3]),
                color_count: uint(a[4]) as u32,
                edge_density: num(a[5]),
                text_area_ratio: num(a[6]),
            };
            let audit = thumbnail::audit(&input);
            let mut out = vec![fmt_num(audit.total)];
            for part in &audit.parts {
                out.push(fmt_num(part.earned));
            }
            out.push(audit.grade.to_string());
            out
        }
        "thumbnail.luma_stats" => {
            let grid = list(a[0]);
            let stats = thumbnail::luma_stats(&grid, uint(a[1]) as usize, uint(a[2]) as usize);
            vec![
                fmt_num(stats.mean_luma),
                fmt_num(stats.luma_stddev),
                fmt_num(stats.edge_density),
            ]
        }
        other => panic!("unknown fixture function {:?}", other),
    }
}

#[test]
fn rust_matches_golden_fixture() {
    let mut cases = 0usize;
    let mut fields = 0usize;

    for (index, line) in GOLDEN.lines().enumerate() {
        let lineno = index + 1;
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let columns: Vec<&str> = line.split('\t').collect();
        assert!(columns.len() >= 3, "line {}: expected >=3 columns", lineno);

        let name = columns[0];
        let expected_raw = columns[columns.len() - 1];
        let args = &columns[1..columns.len() - 1];
        let actual = dispatch(name, args);

        let expected: Vec<String> = if expected_raw.is_empty() {
            Vec::new()
        } else {
            expected_raw.split(';').map(|s| s.to_string()).collect()
        };

        assert_eq!(
            actual.len(),
            expected.len(),
            "line {} ({}): field count mismatch - rust {:?} vs fixture {:?}",
            lineno,
            name,
            actual,
            expected
        );

        for (i, (a, e)) in actual.iter().zip(expected.iter()).enumerate() {
            match (a.parse::<f64>(), e.parse::<f64>()) {
                (Ok(af), Ok(ef)) => {
                    let tolerance = 1e-6_f64.max(ef.abs() * 1e-6);
                    assert!(
                        (af - ef).abs() <= tolerance,
                        "line {} ({} field {}): rust={} fixture={}",
                        lineno,
                        name,
                        i,
                        a,
                        e
                    );
                }
                _ => assert_eq!(
                    a, e,
                    "line {} ({} field {}): string mismatch",
                    lineno, name, i
                ),
            }
            fields += 1;
        }
        cases += 1;
    }

    assert!(
        cases >= 100,
        "expected at least 100 golden cases, saw {}",
        cases
    );
    // The fixture carries 234 field-level expectations today. The floor is a
    // regression guard, not a target: raise it when coverage grows, never lower
    // it to make a red build green.
    assert!(
        fields >= 220,
        "expected at least 220 golden fields, saw {}",
        fields
    );
}

#[test]
fn every_declared_function_is_covered() {
    let mut names: Vec<&str> = GOLDEN
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .filter_map(|l| l.split('\t').next())
        .collect();
    names.sort_unstable();
    names.dedup();
    for required in [
        "metrics.vph",
        "metrics.upload_cadence",
        "outlier.verdict",
        "seo.audit",
        "keyword.score",
        "timing.windows",
        "thumbnail.audit",
    ] {
        assert!(
            names.contains(&required),
            "missing coverage for {}",
            required
        );
    }
}
