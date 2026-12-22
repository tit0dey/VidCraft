'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const yt = require('../src/index.js');

const NOW = new Date('2026-12-21T12:00:00Z');

/* ------------------------------------------------------------------ *
 * JSON extraction
 * ------------------------------------------------------------------ */

test('extractJsonAfter survives braces and quotes inside strings', () => {
  const html = `<script>var ytInitialData = {"a":{"b":"}{ \\"tricky\\" }"},"c":[1,2,3]};</script>`;
  const parsed = yt.extractJsonAfter(html, 'ytInitialData');
  assert.deepEqual(parsed, { a: { b: '}{ "tricky" }' }, c: [1, 2, 3] });
});

test('extractJsonAfter handles window[...] assignment and missing markers', () => {
  const html = `window["ytInitialPlayerResponse"] = {"videoDetails":{"videoId":"abc"}};`;
  const parsed = yt.extractPlayerResponse(html);
  assert.equal(parsed.videoDetails.videoId, 'abc');
  assert.equal(yt.extractJsonAfter('nope', 'ytInitialData'), null);
  assert.equal(yt.extractJsonAfter(html, 'absent'), null);
});

test('extractJsonAfter rejects truncated payloads instead of throwing', () => {
  assert.equal(yt.extractJsonAfter('var ytInitialData = {"a": 1', 'ytInitialData'), null);
});

/* ------------------------------------------------------------------ *
 * Counts, durations, dates
 * ------------------------------------------------------------------ */

test('parseCount understands every YouTube abbreviation', () => {
  const cases = [
    ['1,234,567 views', 1234567],
    ['1.2K views', 1200],
    ['3.4M subscribers', 3400000],
    ['1.5B views', 1500000000],
    ['12K', 12000],
    ['No views', 0],
    ['999', 999],
    ['1.234.567', 1234567],
    ['2.4M views', 2400000],
    ['0 views', 0],
    [null, 0],
    [1234, 1234]
  ];
  for (const [input, expected] of cases) {
    assert.equal(yt.parseCount(input), expected, `parseCount(${JSON.stringify(input)})`);
  }
});

test('parseDuration converts clock strings', () => {
  assert.equal(yt.parseDuration('12:34'), 754);
  assert.equal(yt.parseDuration('1:02:03'), 3723);
  assert.equal(yt.parseDuration('9:07'), 547);
  assert.equal(yt.parseDuration(''), 0);
  assert.equal(yt.parseDuration('live'), 0);
  assert.equal(yt.parseDuration(90), 90);
});

test('parsePublishInfo handles relative, absolute and unknown text', () => {
  assert.equal(yt.parsePublishInfo('2 days ago', NOW).daysAgo, 2);
  assert.equal(yt.parsePublishInfo('Streamed 3 hours ago', NOW).daysAgo, 0.13);
  assert.equal(yt.parsePublishInfo('just now', NOW).daysAgo, 0);
  assert.equal(yt.parsePublishInfo('yesterday', NOW).daysAgo, 1);
  const premiered = yt.parsePublishInfo('Premiered Oct 5, 2024', NOW);
  assert.equal(yt.isoDate(premiered.date), '2024-10-05');
  assert.ok(premiered.daysAgo > 400);
  assert.equal(yt.parsePublishInfo('5 Oct 2024', NOW).date.toISOString(), '2024-10-05T00:00:00.000Z');
  assert.equal(yt.parsePublishInfo('whenever', NOW).daysAgo, null);
  assert.equal(yt.parsePublishInfo('', NOW).daysAgo, null);
});

test('parseAbsoluteDate accepts ISO and both month orders', () => {
  assert.equal(yt.isoDate(yt.parseAbsoluteDate('2024-10-05')), '2024-10-05');
  assert.equal(yt.isoDate(yt.parseAbsoluteDate('Oct 5, 2024')), '2024-10-05');
  assert.equal(yt.isoDate(yt.parseAbsoluteDate('5 October 2024')), '2024-10-05');
  assert.equal(yt.parseAbsoluteDate('not a date'), null);
});

/* ------------------------------------------------------------------ *
 * Watch page
 * ------------------------------------------------------------------ */

function watchHtml() {
  const player = {
    videoDetails: {
      videoId: 'dQw4w9WgXcQ',
      title: 'Rust GUI in 2026: 7 Proven Patterns',
      author: 'Craft Labs',
      channelId: 'UC_craft_labs',
      lengthSeconds: '612',
      viewCount: '412345',
      keywords: ['rust', 'gui', 'egui vs iced'],
      shortDescription: 'Full walkthrough.\n\n0:00 Intro\n1:24 Layout\n\n#rust #gui',
      thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/default.jpg' }, { url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxres.jpg' }] }
    },
    microformat: {
      playerMicroformatRenderer: {
        publishDate: '2026-12-14T09:00:00-08:00',
        category: 'Science & Technology',
        viewCount: '412345',
        owner: { title: { simpleText: 'Craft Labs' }, subscriberCountText: { simpleText: '18.2K subscribers' } }
      }
    },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en', languageCode: 'en', name: { simpleText: 'English' } },
          { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=de', languageCode: 'de', name: { simpleText: 'Deutsch' }, kind: 'asr' }
        ]
      }
    }
  };
  const initial = {
    contents: {
      twoColumnWatchNextResults: {
        results: {
          results: {
            contents: [
              {
                videoPrimaryInfoRenderer: {
                  title: { runs: [{ text: 'Rust GUI in 2026: 7 Proven Patterns' }] },
                  viewCount: { videoViewCountRenderer: { viewCount: { simpleText: '412,345 views' } } },
                  dateText: { simpleText: 'Dec 14, 2026' },
                  videoActions: { menuRenderer: { topLevelButtons: [] } }
                }
              },
              {
                videoSecondaryInfoRenderer: {
                  owner: {
                    videoOwnerRenderer: {
                      title: { runs: [{ text: 'Craft Labs' }] },
                      subscriberCountText: { simpleText: '18.2K subscribers' }
                    }
                  },
                  attributedDescription: { content: 'Full walkthrough.' }
                }
              }
            ]
          }
        }
      }
    },
    engagementPanels: [
      { engagementPanelSectionListRenderer: { content: { commentEntryPointRenderer: {} } } }
    ],
    likeButton: { likeButtonViewModel: { accessibilityText: 'like this video along with 4,201 other people' } }
  };
  return `<html><head><script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script></head>
<body><script>var ytInitialData = ${JSON.stringify(initial)};</script></body></html>`;
}

test('parseWatchPage extracts the full video record', () => {
  const record = yt.parseWatchPage(watchHtml(), { now: NOW });
  assert.ok(record);
  assert.equal(record.videoId, 'dQw4w9WgXcQ');
  assert.equal(record.url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(record.title, 'Rust GUI in 2026: 7 Proven Patterns');
  assert.equal(record.channel.name, 'Craft Labs');
  assert.equal(record.channel.id, 'UC_craft_labs');
  assert.equal(record.channel.subscribers, 18200);
  assert.equal(record.views, 412345);
  assert.equal(record.likes, 4201);
  assert.equal(record.durationSeconds, 612);
  assert.equal(record.publishDate, '2026-12-14');
  assert.equal(record.daysSincePublish, 7.5);
  assert.deepEqual(record.tags, ['rust', 'gui', 'egui vs iced']);
  assert.deepEqual(record.hashtags, ['rust', 'gui']);
  assert.equal(record.isShort, false);
  assert.equal(record.category, 'Science & Technology');
  assert.match(record.thumbnailUrl, /maxres\.jpg$/);
  assert.equal(record.source, 'watch');
});

test('parseWatchPage returns null for non-watch HTML', () => {
  assert.equal(yt.parseWatchPage('<html><body>hello</body></html>'), null);
  assert.equal(yt.parseWatchPage(undefined), null);
});

test('parseCaptionTracks finds every track and its format flags', () => {
  const tracks = yt.parseCaptionTracks(watchHtml());
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].languageCode, 'en');
  assert.equal(tracks[0].name, 'English');
  assert.equal(tracks[0].isAsr, false);
  assert.equal(tracks[1].isAsr, true);
  assert.equal(yt.withJson3(tracks[0].baseUrl), tracks[0].baseUrl + '&fmt=json3');
  assert.equal(yt.withJson3('https://x/y?fmt=vtt&a=1'), 'https://x/y?fmt=json3&a=1');
  assert.equal(yt.withJson3(''), '');
});

test('parseJson3Transcript flattens segments', () => {
  const payload = {
    events: [
      { tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
      { tStartMs: 1500, dDurationMs: 0, segs: [{ utf8: '\n' }] },
      { tStartMs: 2000, dDurationMs: 2500, segs: [{ utf8: 'second line' }] },
      { tStartMs: 5000 }
    ]
  };
  const segments = yt.parseJson3Transcript(JSON.stringify(payload));
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0], { start: 0, duration: 1.5, text: 'Hello world' });
  assert.deepEqual(segments[1], { start: 2, duration: 2.5, text: 'second line' });
  assert.deepEqual(yt.parseJson3Transcript('not json'), []);
  assert.deepEqual(yt.parseJson3Transcript({}), []);
});

test('parseXmlTranscript decodes entities', () => {
  const xml = '<transcript><text start="1.5" dur="2">Tom &amp; Jerry</text><text start="4">A &lt;b&gt;</text></transcript>';
  const segments = yt.parseXmlTranscript(xml);
  assert.equal(segments.length, 2);
  assert.deepEqual(segments[0], { start: 1.5, duration: 2, text: 'Tom & Jerry' });
  assert.equal(segments[1].text, 'A <b>');
  assert.deepEqual(yt.parseXmlTranscript(null), []);
});

/* ------------------------------------------------------------------ *
 * Search, channel, shorts
 * ------------------------------------------------------------------ */

function renderer(overrides) {
  return Object.assign(
    {
      videoId: 'vid00000001',
      title: { runs: [{ text: 'Sample video' }] },
      viewCountText: { simpleText: '1.2M views' },
      publishedTimeText: { simpleText: '3 weeks ago' },
      lengthText: { simpleText: '14:05' },
      ownerText: { runs: [{ text: 'Some Channel', navigationEndpoint: { browseEndpoint: { browseId: 'UC123' } } }] },
      thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/vid00000001/hqdefault.jpg' }] }
    },
    overrides || {}
  );
}

test('parseSearchResults maps video and shorts renderers', () => {
  const initial = {
    contents: {
      sectionListRenderer: {
        contents: [
          { itemSectionRenderer: { contents: [{ videoRenderer: renderer() }, { videoRenderer: renderer({ videoId: 'vid00000002', viewCountText: { simpleText: '890 views' }, lengthText: { simpleText: '3:07' } }) }] } },
          { itemSectionRenderer: { contents: [{ reelItemRenderer: { videoId: 'short000001', headline: { simpleText: 'Short one' }, viewCountText: { simpleText: '45K views' } } }] } },
          { itemSectionRenderer: { contents: [{ shortsLockupViewModel: { entityId: 'shorts-entity', overlayMetadata: { primaryText: { content: 'Lockup short' } }, viewCountText: { simpleText: '9.1K views' }, onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'short000002' } } } } }] } }
        ]
      }
    }
  };
  const html = `<script>var ytInitialData = ${JSON.stringify(initial)};</script>`;
  const items = yt.parseSearchResults(html, { now: NOW });
  assert.equal(items.length, 4);
  const first = items[0];
  assert.equal(first.videoId, 'vid00000001');
  assert.equal(first.views, 1200000);
  assert.equal(first.durationSeconds, 845);
  assert.equal(first.daysSincePublish, 21);
  assert.equal(first.channel.id, 'UC123');
  assert.equal(items[1].views, 890);
  assert.equal(items[2].isShort, true);
  assert.equal(items[2].url, 'https://www.youtube.com/shorts/short000001');
  assert.equal(items[3].videoId, 'short000002');
  assert.deepEqual(yt.parseSearchResults('<html></html>'), []);
});

test('parseChannelPage reads header stats and uploads', () => {
  const initial = {
    header: {
      pageHeaderRenderer: {
        content: {
          pageHeaderViewModel: {
            title: { dynamicTextViewModel: { text: { content: 'Craft Labs' } } },
            metadata: {
              contentMetadataViewModel: {
                metadataRows: [{ metadataParts: [{ text: { content: '18.2K subscribers' } }, { text: { content: '124 videos' } }] }]
              }
            }
          }
        }
      }
    },
    contents: { richGridRenderer: { contents: [{ richItemRenderer: { content: { videoRenderer: renderer() } } }] } }
  };
  const channel = yt.parseChannelPage(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`, { channelId: 'UC123', now: NOW });
  assert.ok(channel);
  assert.equal(channel.channelId, 'UC123');
  assert.equal(channel.subscribers, 18200);
  assert.equal(channel.videoCount, 124);
  assert.equal(channel.videos.length, 1);
  assert.equal(channel.source, 'channel');
  assert.equal(yt.parseChannelPage('<html></html>'), null);
});

test('parseShortsPage reads reel items', () => {
  const initial = { entries: [{ reelItemRenderer: { videoId: 'reel0000001', headline: { simpleText: 'Reel' }, viewCountText: { simpleText: '2.2M views' }, publishedTimeText: { simpleText: '1 day ago' } } }] };
  const items = yt.parseShortsPage(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`, { now: NOW });
  assert.equal(items.length, 1);
  assert.equal(items[0].videoId, 'reel0000001');
  assert.equal(items[0].views, 2200000);
  assert.equal(items[0].daysSincePublish, 1);
  assert.deepEqual(yt.parseShortsPage('<html></html>'), []);
});

/* ------------------------------------------------------------------ *
 * Shorts view counts (regression: v1.1.0 reported "0 views")
 * ------------------------------------------------------------------ */

test('shortsViewText reads every Shorts payload shape and never the title', () => {
  const cases = [
    // Current lockup: count lives in overlayMetadata.secondaryText.
    [{ overlayMetadata: { primaryText: { content: 'Minecraft but every block is lava' }, secondaryText: { content: '69 views' } } }, '69 views'],
    [{ overlayMetadata: { primaryText: { content: 'Title' }, secondaryText: { content: '2.4K views' } } }, '2.4K views'],
    // Mobile payloads only expose accessibilityText.
    [{ accessibilityText: '1.1M views - play Short' }, '1.1M views'],
    [{ accessibilityText: '2,345 views - play Short, 30 seconds' }, '2,345 views'],
    // Older reel renderers still use viewCountText.
    [{ viewCountText: { simpleText: '12K views' } }, '12K views'],
    // A bare count is accepted only when the whole node is a count.
    [{ viewCountText: { simpleText: '980' } }, '980'],
    // Titles that contain digits must never be read as a view count.
    [{ overlayMetadata: { primaryText: { content: '7 mistakes in 2026 that cost 500 dollars' } } }, ''],
    [{ overlayMetadata: { primaryText: { content: 'I tested 3 tools for 30 days' } } }, ''],
    [{}, ''],
    [null, '']
  ];
  for (const [lockup, expected] of cases) {
    assert.equal(yt.shortsViewText(lockup), expected, JSON.stringify(lockup));
  }
});

test('shortsLockupViewModel keeps its real view count (the v1.1.0 bug)', () => {
  const initial = {
    contents: [
      {
        shortsLockupViewModel: {
          entityId: 'shorts-entity',
          overlayMetadata: {
            primaryText: { content: 'Minecraft but every block is lava' },
            secondaryText: { content: '69 views' }
          },
          thumbnail: { sources: [{ url: 'https://i.ytimg.com/vi/short000069/oar2.jpg' }] },
          onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'short000069' } } }
        }
      },
      {
        shortsLockupViewModel: {
          entityId: 'shorts-entity-2',
          overlayMetadata: { primaryText: { content: 'Kitchen build timelapse' }, secondaryText: { content: '2.4K views' } },
          onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'short000240' } } }
        }
      },
      {
        shortsLockupViewModel: {
          entityId: 'shorts-entity-3',
          accessibilityText: '1.1M views - play Short',
          overlayMetadata: { primaryText: { content: 'Massive barn build' } },
          onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'short1100000' } } }
        }
      }
    ]
  };
  const items = yt.parseSearchResults(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`, { now: NOW });
  assert.equal(items.length, 3);
  assert.equal(items[0].views, 69);
  assert.equal(items[0].viewsText, '69 views');
  assert.equal(items[0].title, 'Minecraft but every block is lava');
  assert.equal(items[1].views, 2400);
  assert.equal(items[2].views, 1100000);
  for (const item of items) {
    assert.equal(item.isShort, true);
    assert.ok(item.views > 0, `${item.videoId} must not report zero views`);
  }
});

test('reelItemRenderer falls back to accessibilityText for its count', () => {
  const initial = {
    entries: [
      { reelItemRenderer: { videoId: 'reel0000002', headline: { simpleText: 'Reel two' }, accessibilityText: '8.2K views - play Short' } }
    ]
  };
  const items = yt.parseShortsPage(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`, { now: NOW });
  assert.equal(items.length, 1);
  assert.equal(items[0].views, 8200);
  assert.equal(items[0].viewsText, '8.2K views');
});

test('videoRenderer flags Shorts links and keeps their counts', () => {
  const shortsRenderer = renderer({
    videoId: 'shortvid001',
    viewCountText: { simpleText: '1.1M views' },
    navigationEndpoint: { commandMetadata: { webCommandMetadata: { url: '/shorts/shortvid001' } } }
  });
  delete shortsRenderer.lengthText;
  const initial = { contents: [{ videoRenderer: shortsRenderer }, { videoRenderer: renderer() }] };
  const items = yt.parseSearchResults(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`, { now: NOW });
  assert.equal(items[0].isShort, true);
  assert.equal(items[0].views, 1100000);
  assert.equal(items[1].isShort, false);
});

/* ------------------------------------------------------------------ *
 * Studio table
 * ------------------------------------------------------------------ */

test('parseStudioTable maps YouTube Studio analytics columns', () => {
  const headers = ['Video', 'Video ID', 'Views', 'Impressions', 'Impressions click-through rate', 'Average view duration', 'Watch time (hours)', 'Likes', 'Comments', 'Subscribers'];
  const rows = [
    ['Rust GUI in 2026', 'dQw4w9WgXcQ', '412,345', '1,204,000', '4.62%', '4:12', '3,120.4', '4,201', '381', '+212'],
    ['', 'orphan', '1', '2', '1%', '0:30', '0.1', '0', '0', '0']
  ];
  const records = yt.parseStudioTable(headers, rows);
  assert.equal(records.length, 1, 'rows without a title are dropped');
  assert.equal(records[0].videoId, 'dQw4w9WgXcQ');
  assert.equal(records[0].views, 412345);
  assert.equal(records[0].impressions, 1204000);
  assert.equal(records[0].ctr, 4.62);
  assert.equal(records[0].avgViewDuration, 252);
  assert.equal(records[0].watchTimeHours, 3120.4);
  assert.equal(records[0].likes, 4201);
  assert.equal(records[0].comments, 381);
  assert.equal(records[0].subscribers, 212);
  assert.equal(records[0].raw.length, headers.length);
  assert.deepEqual(yt.parseStudioTable([], []), []);
});

test('parseStudioTable tolerates unknown columns', () => {
  const records = yt.parseStudioTable(['Video', 'Whatever'], [['Title only', 'x']]);
  assert.equal(records.length, 1);
  assert.equal(records[0].views, 0);
  assert.equal(records[0].raw[1], 'x');
});

/* ------------------------------------------------------------------ *
 * URLs, suggestions, normalisation
 * ------------------------------------------------------------------ */

test('resolveVideoId understands every URL shape', () => {
  assert.equal(yt.resolveVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s'), 'dQw4w9WgXcQ');
  assert.equal(yt.resolveVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(yt.resolveVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(yt.resolveVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(yt.resolveVideoId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(yt.resolveVideoId('https://example.com'), '');
});

test('searchQueryFrom decodes the query', () => {
  assert.equal(yt.searchQueryFrom('https://www.youtube.com/results?search_query=rust+gui'), 'rust gui');
  assert.equal(yt.searchQueryFrom('https://www.youtube.com/results?search_query=rust%20gui%20%26'), 'rust gui &');
  assert.equal(yt.searchQueryFrom('https://www.youtube.com/'), '');
});

test('suggestUrl never leaks raw query characters', () => {
  const url = yt.suggestUrl('rust & gui', 'en');
  assert.match(url, /client=firefox/);
  assert.match(url, /ds=yt/);
  assert.ok(!url.includes(' '));
  assert.ok(url.includes('rust%20%26%20gui'));
});

test('parseSuggestions handles arrays, JSONP and junk', () => {
  assert.deepEqual(yt.parseSuggestions('["rust",["rust gui","rust game","rust gui"]]'), ['rust gui', 'rust game']);
  assert.deepEqual(yt.parseSuggestions(['q', [['nested', 0], 'plain']]), ['nested', 'plain']);
  assert.deepEqual(yt.parseSuggestions('garbage'), []);
  assert.deepEqual(yt.parseSuggestions({}), []);
});

test('toVideoRecord normalises into a storable row', () => {
  const record = yt.toVideoRecord(
    { videoId: 'abc', title: 'T', views: 1000, daysSincePublish: 2, channel: { id: 'UC1', name: 'C' } },
    { likes: 50 }
  );
  assert.equal(record.videoId, 'abc');
  assert.equal(record.channelId, 'UC1');
  assert.equal(record.likes, 50);
  assert.equal(record.hoursSincePublish, 48);
  assert.equal(record.daysSincePublish, 2);
  const noDate = yt.toVideoRecord({ videoId: 'x', views: 5 });
  assert.equal(noDate.hoursSincePublish, null);
  assert.equal(noDate.source, 'unknown');
  assert.deepEqual(noDate.tags, []);
});

test('textOf flattens every renderer text shape', () => {
  assert.equal(yt.textOf({ simpleText: 'a' }), 'a');
  assert.equal(yt.textOf({ runs: [{ text: 'a' }, { text: 'b' }] }), 'ab');
  assert.equal(yt.textOf({ content: 'c' }), 'c');
  assert.equal(yt.textOf('d'), 'd');
  assert.equal(yt.textOf(null), '');
});

test('collectByKey walks deeply nested renderers', () => {
  const tree = { a: { b: [{ c: { videoRenderer: { videoId: '1' } } }, { d: { videoRenderer: { videoId: '2' } } }] } };
  const found = yt.collectByKey(tree, 'videoRenderer');
  assert.equal(found.length, 2);
  assert.equal(yt.collectByKey(tree, 'videoRenderer', 1).length, 1);
  assert.equal(yt.findByKey(tree, 'videoRenderer').videoId, '1');
  assert.equal(yt.findByKey(tree, 'missing'), null);
});

/* ------------------------------------------------------------------ *
 * Channel search + avatar
 * ------------------------------------------------------------------ */

test('parseChannelSearch reads channel renderers with stats and avatars', () => {
  const initial = {
    contents: {
      sectionListRenderer: {
        contents: [
          {
            itemSectionRenderer: {
              contents: [
                {
                  channelRenderer: {
                    channelId: 'UCcraftlabs',
                    title: { simpleText: 'Craft Labs' },
                    subscriberCountText: { simpleText: '18.2K subscribers' },
                    videoCountText: { simpleText: '124 videos' },
                    thumbnail: { thumbnails: [{ url: 'https://yt3.googleusercontent.com/small.jpg' }, { url: 'https://yt3.googleusercontent.com/large.jpg' }] },
                    descriptionSnippet: { runs: [{ text: 'Builds things weekly' }] }
                  }
                },
                {
                  channelRenderer: {
                    channelId: 'UCcraftlabs',
                    title: { simpleText: 'Duplicate' }
                  }
                }
              ]
            }
          }
        ]
      }
    }
  };
  const hits = yt.parseChannelSearch(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`);
  assert.equal(hits.length, 1, 'duplicate channel ids collapse');
  assert.equal(hits[0].channelId, 'UCcraftlabs');
  assert.equal(hits[0].title, 'Craft Labs');
  assert.equal(hits[0].subscribers, 18200);
  assert.equal(hits[0].videoCount, 124);
  assert.equal(hits[0].avatarUrl, 'https://yt3.googleusercontent.com/large.jpg');
  assert.equal(hits[0].description, 'Builds things weekly');
  assert.equal(hits[0].source, 'channel-search');
  assert.deepEqual(yt.parseChannelSearch('<html></html>'), []);
});

test('parseChannelSearch drops renderers without an id or title', () => {
  const initial = { contents: [{ channelRenderer: { channelId: '', title: { simpleText: 'x' } } }, { channelRenderer: { channelId: 'UC1' } }] };
  assert.deepEqual(yt.parseChannelSearch(`<script>var ytInitialData = ${JSON.stringify(initial)};</script>`), []);
});

test('avatarFrom prefers the Open Graph image and falls back to channel metadata', () => {
  const html = '<meta property="og:image" content="https://yt3.googleusercontent.com/og.jpg">';
  assert.equal(yt.avatarFrom(html, null), 'https://yt3.googleusercontent.com/og.jpg');

  const initial = { metadata: { channelMetadataRenderer: { avatar: { thumbnails: [{ url: 'https://yt3.googleusercontent.com/a.jpg' }] } } } };
  assert.equal(yt.avatarFrom('<html></html>', initial), 'https://yt3.googleusercontent.com/a.jpg');
  assert.equal(yt.avatarFrom('<html></html>', null), '');
  assert.equal(yt.avatarFrom('<meta property="og:image" content="not-a-url">', null), '');
});

test('parseChannelPage exposes the avatar', () => {
  const initial = { header: { pageHeaderRenderer: { content: { pageHeaderViewModel: { title: { dynamicTextViewModel: { text: { content: 'Craft Labs' } } } } } } } };
  const html = `<meta property="og:image" content="https://yt3.googleusercontent.com/chan.jpg"><script>var ytInitialData = ${JSON.stringify(initial)};</script>`;
  const channel = yt.parseChannelPage(html, { channelId: 'UC1' });
  assert.equal(channel.avatarUrl, 'https://yt3.googleusercontent.com/chan.jpg');
});
