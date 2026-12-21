# Metrics reference

Every number VidCraft shows is defined here, implemented twice — once in
`packages/core-rust` (the source of truth) and once in
`apps/extension/src/scoring.js` (the JavaScript mirror) — and locked together by
`packages/core-rust/fixtures/golden.tsv` (119 cases) plus
`apps/extension/test/scoring.test.js`.

If a number is not on this page, VidCraft does not display it.

---

## Velocity

| Metric | Formula | Notes |
| --- | --- | --- |
| `vph` | `views / max(hoursSincePublish, 1)` | Hours, not days, so a 3-hour-old and a 3-year-old video are comparable. The `max(…, 1)` guard stops a brand-new upload from dividing by zero. |
| `engagementRate` | `(likes + comments) / views × 100` | Clamped to 0–100. The only rate that survives YouTube hiding dislike counts. |
| `engagementScore` | `100 × (1 − e^(−rate / 4))` | Squashing curve: 4% ≈ 63 points, 8% ≈ 86, 12% ≈ 95. Diminishing returns, never a hard ceiling. |
| `recencyWeight` | `e^(−ageDays / 30)` | Used only inside the outlier score, so an old viral hit stops being a template. |

## Outlier multiplier

```
multiplier   = views / median(views of the channel's recent uploads)     sample ≥ 3
outlierScore = multiplier × (0.25 + 0.75 × recencyWeight)
isOutlier    = multiplier ≥ 2.0
```

| Tier | Multiplier |
| --- | --- |
| `baseline` | < 1.5 |
| `solid` | 1.5 – 3 |
| `strong` | 3 – 6 |
| `viral` | 6 – 12 |
| `mega` | ≥ 12 |

Fewer than three comparable uploads → the UI prints *not enough data* and no
badge is drawn. A multiplier is never estimated from a single video, and the
feed badge appears only when at least three videos from the same channel are on
screen.

## SEO audit (100 points)

| Section | Max | What scores |
| --- | --- | --- |
| Title | 25 | Length, keyword placement, digits, power words, no all-caps spam |
| Description | 20 | Length, keyword in the first 150 chars, chapters, link, call to action |
| Tags | 15 | 8–15 unique tags, head term plus long-tail, no duplication |
| Thumbnail | 15 | `thumbnail total / 100 × 15` — the pixel audit below, folded in |
| Engagement | 15 | `engagementScore / 100 × 15` |
| Metadata | 10 | 1–3 hashtags (3), duration suited to the format (3), keyword present in a hashtag (2), description not a verbatim copy of the title (2) |

Grades: `S ≥ 90`, `A ≥ 80`, `B ≥ 65`, `C ≥ 50`, else `D`.

Every section returns `{ key, label, earned, possible }` and the audit adds
`tips[{ id, severity, pointsAvailable, message }]`. Severity is derived from the
points lost, not from taste: `≥ 5` critical, `≥ 2.5` warning, otherwise idea.
That is why the Coach can say "you are leaving 6.2 of 100 points on the table"
and be right.

## Thumbnail audit (100 points)

Computed from decoded pixels — the image is drawn to a canvas, downsampled, and
never uploaded:

| Section | Points | Threshold |
| --- | --- | --- |
| Resolution | 25 | 1280×720 or larger |
| Aspect ratio | 15 | 16:9 within ±0.02 |
| Contrast | 20 | luminance standard deviation ≥ 60 |
| Exposure | 15 | mean luma inside 90–170 |
| Clarity | 15 | ≤ 45 quantised colours and edge density ≤ 0.35 |
| Text coverage | 10 | 5–25% of pixels |

This is a legibility and composition score. It is **not** a click-through
prediction — only YouTube has that data, and VidCraft does not invent it.

## Opportunity Engine

There is no public endpoint that returns real YouTube search volume, so VidCraft
never pretends to know it. Five observable signals produce the score:

```
depth      = log10(1 + uniquePhrases) / log10(1 + 200)
breadth    = lettersWithResults / 26
views      = log10(1 + medianTopViews) / log10(1 + 1_000_000)
freshness  = e^(−daysSinceNewestUpload / 45)

demand     = 35·depth + 25·breadth + 25·views + 15·freshness

viewPress  = log10(1 + medianTopViews) / log10(1 + 1_000_000)
vphPress   = log10(1 + medianTopVph)   / log10(1 + 500)
authority  = log10(1 + medianChannelSubs) / log10(1 + 1_000_000)
smallRatio = smallChannelCount / max(verifiedChannels, 1)

competition = 40·viewPress + 30·(1 − smallRatio) + 20·vphPress + 10·authority
ease        = 100 − competition
opportunity = √(demand × ease)
```

- **Unique phrases**: the seed plus the union of `seed + " a"…" z"`, deduplicated
  case-insensitively. `lettersWithResults` counts how many of the 26 expansions
  returned anything: 26/26 is a living category, 4/26 is a dead end.
- **Median top views / VPH**: the real top-20 SERP, parsed from `ytInitialData`.
- **Small channels**: channels with a *verified* subscriber count below 50,000,
  read from their channel page. Unverified channels are excluded from the ratio,
  never assumed to be small.
- The **geometric mean** is deliberate: a keyword needs both demand and ease. A
  huge demand with zero chance to rank scores no better than an easy niche with
  mild demand.

Verdicts:

| Verdict | Condition |
| --- | --- |
| `Goldmine` | `opportunity ≥ 65` and `demand ≥ 45` and `competition ≤ 60` |
| `Worth Targeting` | `opportunity ≥ 45` |
| `Crowded` | `opportunity ≥ 25` |
| `Avoid` | `opportunity < 25` |
| `No Data` | no autocomplete phrases **and** no SERP sample — the honest answer |

## Cadence

```
gaps        = differences between sorted upload ages (days)
consistency = 1 − stddev(gaps) / mean(gaps)         (0.5 when there are < 2 gaps)
frequency   = min(uploadsLast28Days / 8, 1)
cadenceScore = 60·consistency + 40·frequency
```

Eight uploads per 28 days is the reference rhythm for a channel posting twice a
week; beyond that, consistency matters more than volume, so frequency stops
paying.

## Timing heatmap

Publish times are bucketed into a 7 × 24 grid (168 cells). Each cell holds the
mean VPH of videos published in that window, smoothed with a prior
(`strength 1`, `fraction 0.4` of the global mean) so a single lucky upload cannot
paint a fake peak. Scores are normalised against the busiest cell; the top three
two-hour windows on distinct weekdays become `topWindows`. Cells with no
observations render as "no data".

---

## Why "No Data" is a feature

Most free tools fill gaps with estimates so their dashboards always look full.
VidCraft does the opposite: an unverifiable subscriber count is dropped, a
one-video channel produces no multiplier, and a keyword with no SERP returns
`No Data`. A score you cannot trace back to an observation does not exist in
this codebase.
