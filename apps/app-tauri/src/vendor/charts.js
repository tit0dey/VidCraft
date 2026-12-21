/* AUTO-GENERATED from packages/ui/src/charts.js by scripts/vendor.mjs - do not edit. */
/**
 * VidCraft pure-SVG chart primitives.
 *
 * No chart library, no canvas, no runtime: every function returns a string of
 * valid SVG that can be dropped into a Shadow DOM, an iframe-free popup or the
 * Tauri WebView. Everything is themeable through `currentColor` and the CSS
 * custom properties defined in `theme.css`.
 *
 * All user-supplied text passes through `escapeHtml`, so a video titled
 * `</svg><script>` cannot break out of the chart.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VidCraftCharts = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.1.0';
  var DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  /** Escapes text for safe interpolation into markup or attributes. */
  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Formats a count the way YouTube does: 1.2K, 3.4M, 1.1B. */
  function formatCount(value) {
    var n = Number(value);
    if (!Number.isFinite(n)) {
      return '0';
    }
    var abs = Math.abs(n);
    if (abs >= 1e9) {
      return trimZero(n / 1e9) + 'B';
    }
    if (abs >= 1e6) {
      return trimZero(n / 1e6) + 'M';
    }
    if (abs >= 1e3) {
      return trimZero(n / 1e3) + 'K';
    }
    return String(Math.round(n));
  }

  function trimZero(n) {
    var rounded = Math.round(n * 10) / 10;
    return Math.abs(rounded - Math.round(rounded)) < 1e-9
      ? String(Math.round(rounded))
      : rounded.toFixed(1);
  }

  /** Formats seconds as `m:ss` / `h:mm:ss`. */
  function formatDuration(seconds) {
    var total = Math.max(0, Math.round(Number(seconds) || 0));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var pad = function (x) { return x < 10 ? '0' + x : String(x); };
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  }

  /** "3 days ago" style relative time from an ISO string or Date. */
  function timeAgo(value, now) {
    if (!value) {
      return 'unknown';
    }
    var date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return 'unknown';
    }
    var reference = now instanceof Date ? now : new Date();
    var seconds = Math.max(0, (reference.getTime() - date.getTime()) / 1000);
    var units = [
      [31536000, 'year'],
      [2592000, 'month'],
      [604800, 'week'],
      [86400, 'day'],
      [3600, 'hour'],
      [60, 'minute']
    ];
    for (var i = 0; i < units.length; i += 1) {
      var count = Math.floor(seconds / units[i][0]);
      if (count >= 1) {
        return count + ' ' + units[i][1] + (count === 1 ? '' : 's') + ' ago';
      }
    }
    return 'just now';
  }

  /** Builds a `<polyline>` sparkline, normalised to the box. */
  function sparkline(values, options) {
    var opts = options || {};
    var width = opts.width || 160;
    var height = opts.height || 40;
    var padding = opts.padding === undefined ? 2 : opts.padding;
    var series = (values || []).map(function (v) { return Number(v) || 0; });
    if (series.length === 0) {
      series = [0, 0];
    }
    if (series.length === 1) {
      series = [series[0], series[0]];
    }
    var min = Math.min.apply(null, series);
    var max = Math.max.apply(null, series);
    var span = max - min || 1;
    var innerW = Math.max(1, width - padding * 2);
    var innerH = Math.max(1, height - padding * 2);
    var step = innerW / (series.length - 1);
    var points = series.map(function (value, index) {
      var x = padding + index * step;
      var y = padding + innerH - ((value - min) / span) * innerH;
      return round2(x) + ',' + round2(y);
    });
    var areaPoints = padding + ',' + (height - padding) + ' ' + points.join(' ') + ' ' + (padding + innerW) + ',' + (height - padding);
    var label = opts.label || 'Trend';
    var stroke = opts.stroke || 'currentColor';
    var fill = opts.fill || 'none';
    return (
      '<svg class="vc-spark" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height +
      '" role="img" aria-label="' + escapeHtml(label) + '" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">' +
      '<polygon points="' + areaPoints + '" fill="' + escapeHtml(fill) + '" opacity="0.18"/>' +
      '<polyline points="' + points.join(' ') + '" fill="none" stroke="' + escapeHtml(stroke) +
      '" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + points[points.length - 1].split(',')[0] + '" cy="' + points[points.length - 1].split(',')[1] +
      '" r="2.5" fill="' + escapeHtml(stroke) + '"/>' +
      '</svg>'
    );
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /** Horizontal bar chart with labels on the left and values on the right. */
  function barChart(items, options) {
    var opts = options || {};
    var width = opts.width || 320;
    var rowHeight = opts.rowHeight || 24;
    var gap = 6;
    var rows = items || [];
    var height = Math.max(rowHeight, rows.length * (rowHeight + gap));
    var labelWidth = Math.round(width * 0.42);
    var valueWidth = 54;
    var barWidth = Math.max(10, width - labelWidth - valueWidth);
    var max = rows.reduce(function (acc, item) {
      return Math.max(acc, Number(item.value) || 0);
    }, 0) || 1;
    var parts = [
      '<svg class="vc-bars" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height +
      '" role="img" aria-label="' + escapeHtml(opts.label || 'Comparison') + '" xmlns="http://www.w3.org/2000/svg">'
    ];
    rows.forEach(function (item, index) {
      var y = index * (rowHeight + gap);
      var value = Number(item.value) || 0;
      var w = Math.max(1, (value / max) * barWidth);
      var color = item.color || 'currentColor';
      parts.push(
        '<text x="0" y="' + (y + rowHeight * 0.7) + '" font-size="12" fill="currentColor" class="vc-bars__label">' +
        escapeHtml(item.label) + '</text>'
      );
      parts.push(
        '<rect x="' + labelWidth + '" y="' + (y + rowHeight * 0.25) + '" width="' + round2(w) + '" height="' +
        round2(rowHeight * 0.5) + '" rx="4" fill="' + escapeHtml(color) + '"/>'
      );
      parts.push(
        '<text x="' + (labelWidth + barWidth + 6) + '" y="' + (y + rowHeight * 0.7) +
        '" font-size="12" fill="currentColor" text-anchor="start" opacity="0.75">' +
        escapeHtml(item.display === undefined ? formatCount(value) : item.display) + '</text>'
      );
    });
    parts.push('</svg>');
    return parts.join('');
  }

  /** 7x24 heatmap. `cells` is 168 values 0-100 in `weekday * 24 + hour` order. */
  function heatmap(cells, options) {
    var opts = options || {};
    var cell = opts.cell || 12;
    var gap = opts.gap || 2;
    var width = 24 * (cell + gap);
    var height = 7 * (cell + gap) + 14;
    var data = cells && cells.length === 168 ? cells : new Array(168).fill(0);
    var max = Math.max.apply(null, data.concat([1]));
    var parts = [
      '<svg class="vc-heat" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height +
      '" role="img" aria-label="' + escapeHtml(opts.label || 'Best time to publish heatmap') +
      '" xmlns="http://www.w3.org/2000/svg">'
    ];
    for (var day = 0; day < 7; day += 1) {
      for (var hour = 0; hour < 24; hour += 1) {
        var value = Number(data[day * 24 + hour]) || 0;
        var intensity = max > 0 ? value / max : 0;
        parts.push(
          '<rect x="' + round2(hour * (cell + gap)) + '" y="' + round2(day * (cell + gap) + 14) +
          '" width="' + cell + '" height="' + cell + '" rx="2" fill="' + escapeHtml(opts.color || '#22d3ee') +
          '" opacity="' + round2(0.08 + intensity * 0.92) + '"><title>' + escapeHtml(DAY_LABELS[day] + ' ' + hour + ':00 - ' + round2(value)) + '</title></rect>'
        );
      }
      parts.push(
        '<text x="0" y="' + round2(day * (cell + gap) + 14 + cell - 2) + '" font-size="9" fill="currentColor" opacity="0.6">' +
        DAY_LABELS[day] + '</text>'
      );
    }
    parts.push('</svg>');
    return parts.join('');
  }

  /** Score ring with a letter grade in the middle. */
  function donutGauge(score, options) {
    var opts = options || {};
    var size = opts.size || 96;
    var stroke = opts.stroke || 9;
    var radius = (size - stroke) / 2;
    var circumference = 2 * Math.PI * radius;
    var value = Math.max(0, Math.min(100, Number(score) || 0));
    var dash = (value / 100) * circumference;
    var grade = opts.grade || gradeOf(value);
    var color = opts.color || gradeColor(grade);
    return (
      '<svg class="vc-donut" viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size +
      '" role="img" aria-label="' + escapeHtml(opts.label || 'Score ' + Math.round(value) + ' out of 100') + '" xmlns="http://www.w3.org/2000/svg">' +
      '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + round2(radius) + '" fill="none" stroke="currentColor" stroke-opacity="0.15" stroke-width="' + stroke + '"/>' +
      '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + round2(radius) + '" fill="none" stroke="' + escapeHtml(color) +
      '" stroke-width="' + stroke + '" stroke-linecap="round" stroke-dasharray="' + round2(dash) + ' ' + round2(circumference) +
      '" transform="rotate(-90 ' + size / 2 + ' ' + size / 2 + ')"/>' +
      '<text x="' + size / 2 + '" y="' + (size / 2 + 2) + '" text-anchor="middle" font-size="' + round2(size * 0.26) +
      '" font-weight="700" fill="currentColor">' + escapeHtml(grade) + '</text>' +
      '<text x="' + size / 2 + '" y="' + (size / 2 + round2(size * 0.22)) + '" text-anchor="middle" font-size="' + round2(size * 0.13) +
      '" fill="currentColor" opacity="0.65">' + round2(value) + '</text>' +
      '</svg>'
    );
  }

  function gradeOf(score) {
    if (score >= 90) { return 'S'; }
    if (score >= 80) { return 'A'; }
    if (score >= 65) { return 'B'; }
    if (score >= 50) { return 'C'; }
    return 'D';
  }

  function gradeColor(grade) {
    switch (grade) {
      case 'S': return '#22d3ee';
      case 'A': return '#34d399';
      case 'B': return '#fbbf24';
      case 'C': return '#fb923c';
      default: return '#f87171';
    }
  }

  /** Small pill used for outlier tiers and keyword verdicts. */
  function badge(label, kind) {
    return '<span class="vc-badge vc-badge--' + escapeHtml(kind || 'neutral') + '">' + escapeHtml(label) + '</span>';
  }

  /** Converts markup to a data URI usable in `<img src>` or CSS. */
  function svgToDataUri(svg) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(String(svg || ''));
  }

  /** Row of progress bars for the SEO audit breakdown. */
  function scoreBreakdown(parts, options) {
    var opts = options || {};
    var rows = (parts || []).map(function (part) {
      return {
        label: part.label + ' (' + round2(part.earned) + '/' + part.possible + ')',
        value: (Number(part.earned) || 0) / (Number(part.possible) || 1) * 100,
        display: Math.round((Number(part.earned) || 0) / (Number(part.possible) || 1) * 100) + '%',
        color: part.earned / part.possible >= 0.8 ? '#34d399' : part.earned / part.possible >= 0.5 ? '#fbbf24' : '#f87171'
      };
    });
    return barChart(rows, Object.assign({ label: 'Score breakdown' }, opts));
  }

  return {
    VERSION: VERSION,
    DAY_LABELS: DAY_LABELS,
    escapeHtml: escapeHtml,
    formatCount: formatCount,
    formatDuration: formatDuration,
    timeAgo: timeAgo,
    sparkline: sparkline,
    barChart: barChart,
    heatmap: heatmap,
    donutGauge: donutGauge,
    gradeOf: gradeOf,
    gradeColor: gradeColor,
    badge: badge,
    svgToDataUri: svgToDataUri,
    scoreBreakdown: scoreBreakdown
  };
});
