//! Best-time-to-publish analysis: a 7x24 VPH heatmap plus the top three
//! two-hour publishing windows for the week.
//!
//! Input is whatever performance history VidCraft has collected locally from
//! the creator's own channel (day of week, publish hour, VPH). No network, no
//! third-party benchmarks.

use crate::metrics::round_to;

/// Number of weekdays in the grid (0 = Sunday).
pub const DAYS: usize = 7;
/// Hours in a day.
pub const HOURS: usize = 24;
/// Cells in the heatmap.
pub const CELLS: usize = DAYS * HOURS;

/// One historical upload performance sample.
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    /// 0 = Sunday ... 6 = Saturday (browser `Date.getDay()` order).
    pub weekday: u8,
    /// Local publish hour, 0-23.
    pub hour: u8,
    /// Views per hour the upload settled at.
    pub vph: f64,
}

/// A recommended publish window.
#[derive(Debug, Clone, PartialEq)]
pub struct PublishWindow {
    pub weekday: u8,
    pub start_hour: u8,
    /// Exclusive end hour, `1..=24`.
    pub end_hour: u8,
    /// Relative strength (0-100 scale is applied to [`TimingReport::cells`]).
    pub score: f64,
}

/// Heatmap + recommended windows.
#[derive(Debug, Clone, PartialEq)]
pub struct TimingReport {
    /// 168 row-major cells, `weekday * 24 + hour`, normalised to 0-100.
    pub cells: Vec<f64>,
    pub top_windows: Vec<PublishWindow>,
    pub peak_vph: f64,
    /// Weekday of the strongest window, or `-1` when there is no data.
    pub best_weekday: i32,
    pub sample_count: u32,
}

/// How much weight an unseen cell inherits from the channel-wide mean.
const PRIOR_STRENGTH: f64 = 1.0;
/// Unseen cells are assumed to be this fraction of the channel mean, so an
/// empty Tuesday does not look as good as a proven one.
const PRIOR_FRACTION: f64 = 0.4;

/// Builds the heatmap and picks the top three non-overlapping weekday windows.
pub fn analyze(samples: &[Sample]) -> TimingReport {
    let mut sums = [0.0f64; CELLS];
    let mut counts = [0u32; CELLS];
    let mut total = 0.0;
    let mut n: u32 = 0;
    let mut peak = 0.0f64;

    for s in samples {
        if s.weekday as usize >= DAYS || s.hour as usize >= HOURS || !s.vph.is_finite() || s.vph < 0.0
        {
            continue;
        }
        let idx = s.weekday as usize * HOURS + s.hour as usize;
        sums[idx] += s.vph;
        counts[idx] += 1;
        total += s.vph;
        n += 1;
        if s.vph > peak {
            peak = s.vph;
        }
    }

    let global_mean = if n > 0 { total / n as f64 } else { 0.0 };
    let prior_mean = global_mean * PRIOR_FRACTION;

    let mut smoothed = [0.0f64; CELLS];
    let mut max_value = 0.0f64;
    for (i, cell) in smoothed.iter_mut().enumerate() {
        let v = (sums[i] + PRIOR_STRENGTH * prior_mean) / (counts[i] as f64 + PRIOR_STRENGTH);
        *cell = v;
        if v > max_value {
            max_value = v;
        }
    }

    let mut cells = vec![0.0f64; CELLS];
    if max_value > 0.0 {
        for (i, cell) in cells.iter_mut().enumerate() {
            *cell = round_to(smoothed[i] / max_value * 100.0, 1);
        }
    }

    let mut candidates: Vec<(f64, u8, u8)> = Vec::with_capacity(DAYS * 23);
    for day in 0..DAYS {
        for hour in 0..(HOURS - 1) {
            // Only windows we have actually observed compete: recommending an
            // empty Tuesday because the prior is generous would be a lie.
            let observed = counts[day * HOURS + hour] + counts[day * HOURS + hour + 1];
            if observed == 0 {
                continue;
            }
            let a = smoothed[day * HOURS + hour];
            let b = smoothed[day * HOURS + hour + 1];
            candidates.push((round_to((a + b) / 2.0, 4), day as u8, hour as u8));
        }
    }
    candidates.sort_by(|x, y| {
        y.0.partial_cmp(&x.0)
            .unwrap_or(core::cmp::Ordering::Equal)
            .then_with(|| x.1.cmp(&y.1))
            .then_with(|| y.2.cmp(&x.2))
    });

    let mut top_windows: Vec<PublishWindow> = Vec::new();
    let mut used_days: Vec<u8> = Vec::new();
    for (score, day, hour) in candidates {
        if score <= 0.0 {
            break;
        }
        if used_days.contains(&day) {
            continue;
        }
        used_days.push(day);
        top_windows.push(PublishWindow {
            weekday: day,
            start_hour: hour,
            end_hour: hour + 2,
            score: round_to(score, 2),
        });
        if top_windows.len() == 3 {
            break;
        }
    }

    let best_weekday = match top_windows.first() {
        Some(w) => w.weekday as i32,
        None => -1,
    };

    TimingReport {
        cells,
        top_windows,
        peak_vph: round_to(peak, 2),
        best_weekday,
        sample_count: n,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(weekday: u8, hour: u8, vph: f64) -> Sample {
        Sample {
            weekday,
            hour,
            vph,
        }
    }

    #[test]
    fn empty_history_is_safe() {
        let r = analyze(&[]);
        assert_eq!(r.cells.len(), CELLS);
        assert!(r.cells.iter().all(|c| *c == 0.0));
        assert!(r.top_windows.is_empty());
        assert_eq!(r.best_weekday, -1);
        assert_eq!(r.sample_count, 0);
    }

    #[test]
    fn peak_cell_normalises_to_hundred() {
        let r = analyze(&[
            sample(2, 18, 200.0),
            sample(2, 18, 200.0),
            sample(2, 18, 200.0),
            sample(3, 10, 100.0),
            sample(5, 20, 50.0),
        ]);
        assert_eq!(r.cells[2 * 24 + 18], 100.0);
        assert!(r.cells[3 * 24 + 10] < 100.0);
        assert_eq!(r.sample_count, 5);
        assert_eq!(r.peak_vph, 200.0);
        assert_eq!(r.best_weekday, 2);
        assert_eq!(r.top_windows.len(), 3);
        assert_eq!(r.top_windows[0].weekday, 2);
        assert_eq!(r.top_windows[0].start_hour, 18);
        assert_eq!(r.top_windows[0].end_hour, 20);
    }

    #[test]
    fn invalid_samples_are_ignored() {
        let r = analyze(&[
            sample(9, 4, 100.0),
            sample(1, 30, 100.0),
            sample(1, 4, -5.0),
            sample(1, 4, 10.0),
        ]);
        assert_eq!(r.sample_count, 1);
        assert_eq!(r.peak_vph, 10.0);
    }

    #[test]
    fn windows_use_distinct_weekdays() {
        let r = analyze(&[
            sample(1, 9, 100.0),
            sample(1, 9, 120.0),
            sample(4, 15, 90.0),
            sample(6, 21, 80.0),
        ]);
        let mut days: Vec<u8> = r.top_windows.iter().map(|w| w.weekday).collect();
        days.sort();
        days.dedup();
        assert_eq!(days.len(), r.top_windows.len());
    }
}
