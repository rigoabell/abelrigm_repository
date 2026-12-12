// ==UserScript==
// @name         FCLM Condense Direct Rows (abelrigm)
// @namespace    https://github.com/rigoabell/abelrigm_repository
// @version      1.0.9
// @description  Collapse consecutive direct-work rows on FCLM Time Details into one purple row. Shows who edited time and the shift days. Blocks the page when Whomst edited is also on.
// @author       abelrigm
// @match        *://fclm-portal.amazon.com/*
// @match        *://*.fclm-portal.amazon.com/*
// @match        *://fclm-portal*.amazon.com/*
// @match        *://*.proxy.amazon.com/*
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/fclm-condense-direct-rows.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/fclm-condense-direct-rows.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';

  // Direct Function is the purple work bar. Each path change is its own row.
  // Consecutive purple rows become one row. Clock, indirect, and time off task stay.
  var GAP_MINUTES = 5;
  var PURPLE = '#9900cc';
  var CLOCK_KEY = 'fclm-condense-hide-clock';
  var hideClock = false;
  var stretchSerial = 0;
  var ganttCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function list(nodes) {
    if (!nodes) return [];
    return Array.prototype.slice.call(nodes);
  }

  function cellText(cell) {
    return String((cell && (cell.textContent || cell.innerText)) || '').replace(/\s+/g, ' ').trim();
  }

  function childCells(row) {
    return list(row && row.children).filter(function (el) {
      var tag = String(el.tagName || '').toUpperCase();
      return tag === 'TD' || tag === 'TH';
    });
  }

  function columnCells(row) {
    var tds = childCells(row);
    function byClass(re) {
      for (var i = 0; i < tds.length; i++) {
        if (re.test(String(tds[i].className || ''))) return tds[i];
      }
      return null;
    }
    var chart = byClass(/chart|gantt|timeline|graph|time-sgement|time-segment/i) || tds[tds.length - 1] || null;
    var duration = byClass(/rightalign|duration/i);
    if (!duration && tds.length >= 5) duration = tds[3];
    if (duration === chart) duration = null;
    var name = byClass(/\bname\b/i) || tds[0] || null;
    var start = byClass(/\bstart\b/i) || (tds[1] && tds[1] !== chart ? tds[1] : null);
    var end = byClass(/\bend\b/i) || (tds[2] && tds[2] !== chart ? tds[2] : null);
    return { name: name, start: start, end: end, duration: duration, chart: chart, tds: tds };
  }

  function pxProp(style, name) {
    var re = new RegExp('(?:^|;)\\s*' + name.replace(/-/g, '\\-') + '\\s*:\\s*([\\d.]+)px', 'i');
    var match = re.exec(String(style || ''));
    return match ? parseFloat(match[1]) : null;
  }

  function pctProp(style, name) {
    var re = new RegExp('(?:^|;)\\s*' + name.replace(/-/g, '\\-') + '\\s*:\\s*([\\d.]+)%', 'i');
    var match = re.exec(String(style || ''));
    return match ? parseFloat(match[1]) : null;
  }

  function parseColor(input) {
    var text = String(input || '').trim().toLowerCase();
    if (!text || text === 'transparent') return null;
    if (text === 'purple' || text === 'rebeccapurple') return [128, 0, 128];
    var hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
    if (hex) {
      var h = hex[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    var rgb = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(text);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    return null;
  }

  function isPurple(input) {
    var rgb = parseColor(input);
    if (!rgb) return false;
    var r = rgb[0];
    var g = rgb[1];
    var b = rgb[2];
    if (r < 80 || b < 80) return false;
    if (g >= r && g >= b) return false;
    return (r + b) > g * 2;
  }

  function meaningfulColor(input) {
    var rgb = parseColor(input);
    if (!rgb) return '';
    if (rgb[0] > 245 && rgb[1] > 245 && rgb[2] > 245) return '';
    if (rgb[0] < 12 && rgb[1] < 12 && rgb[2] < 12) return '';
    return String(input || '').replace(/!important/ig, '').trim();
  }

  function colorOf(el, style) {
    var inline = '';
    var match = /(?:background-color|background)\s*:\s*([^;]+)/i.exec(style || '');
    if (match) inline = meaningfulColor(match[1]);
    if (inline) return inline;
    if (typeof getComputedStyle === 'function' && el) {
      try {
        var computed = getComputedStyle(el).backgroundColor;
        var usable = meaningfulColor(computed);
        if (usable) return usable;
      } catch (err) { /* stylesheet color is optional */ }
    }
    return '';
  }

  function chartWidth(cell) {
    var n = cell && (cell.clientWidth || cell.offsetWidth);
    if (n > 20) return n;
    var attr = parseFloat(cell && cell.getAttribute && cell.getAttribute('width'));
    return isFinite(attr) ? attr : 0;
  }

  function rectBar(el, cell) {
    if (!el || !cell || typeof el.getBoundingClientRect !== 'function' || typeof cell.getBoundingClientRect !== 'function') return null;
    var bar = el.getBoundingClientRect();
    var host = cell.getBoundingClientRect();
    if (!(bar.width > 1) || !(host.width > 0) || bar.height <= 2) return null;
    return { left: bar.left - host.left, width: bar.width, height: bar.height };
  }

  function imageBars(cell) {
    var imgs = list(cell.querySelectorAll('img'));
    var offset = 0;
    var bars = [];
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      if (img.classList && (img.classList.contains('fclm-direct-merged-bar') || img.classList.contains('fclm-direct-source-hidden'))) continue;
      var width = parseFloat(img.getAttribute('width') || '0');
      var height = parseFloat(img.getAttribute('height') || '0');
      if (!(width > 0)) continue;
      if (!(height > 2)) {
        offset += width;
        continue;
      }
      var style = img.getAttribute('style') || '';
      var margin = pxProp(style, 'margin-left');
      bars.push({
        left: margin != null ? margin : offset,
        width: width,
        height: height,
        unit: 'px',
        color: colorOf(img, style),
        el: img
      });
      offset += width;
    }
    return bars;
  }

  function boxBars(cell) {
    var nodes = list(cell.querySelectorAll('div, span'));
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.classList && (el.classList.contains('fclm-direct-merged-bar') || el.classList.contains('fclm-direct-source-hidden'))) continue;
      var style = el.getAttribute('style') || '';
      var widthPx = pxProp(style, 'width');
      var widthPct = pctProp(style, 'width');
      var leftPx = pxProp(style, 'margin-left');
      if (leftPx == null) leftPx = pxProp(style, 'left');
      var leftPct = pctProp(style, 'margin-left');
      if (leftPct == null) leftPct = pctProp(style, 'left');
      var left = null;
      var width = null;
      var unit = 'px';
      if (widthPx != null && leftPx != null) {
        width = widthPx;
        left = leftPx;
      } else if (widthPct != null && leftPct != null) {
        unit = '%';
        width = widthPct;
        left = leftPct;
      }
      if (left == null || !(width > 0)) continue;
      out.push({
        left: left,
        width: width,
        height: pxProp(style, 'height') || 14,
        unit: unit,
        color: colorOf(el, style),
        el: el
      });
    }
    return out;
  }

  function segmentBars(cell) {
    if (!cell || !cell.querySelectorAll) return [];
    var nodes = list(cell.querySelectorAll('.time-segment, p'));
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.classList && (el.classList.contains('fclm-direct-merged-bar') || el.classList.contains('fclm-direct-source-hidden'))) continue;
      var isSegment = el.classList && el.classList.contains('time-segment');
      if (!isSegment && String(el.tagName || '').toUpperCase() !== 'P') continue;
      var style = el.getAttribute('style') || '';
      var widthPct = pctProp(style, 'width');
      var leftPct = pctProp(style, 'left');
      if (leftPct == null) leftPct = pctProp(style, 'margin-left');
      if (widthPct != null && leftPct != null) {
        out.push({
          left: leftPct,
          width: widthPct,
          height: 12,
          unit: '%',
          color: colorOf(el, style) || PURPLE,
          el: el
        });
        continue;
      }
      var widthPx = pxProp(style, 'width');
      var leftPx = pxProp(style, 'left');
      if (leftPx == null) leftPx = pxProp(style, 'margin-left');
      if (widthPx != null && leftPx != null) {
        out.push({
          left: leftPx,
          width: widthPx,
          height: pxProp(style, 'height') || 12,
          unit: 'px',
          color: colorOf(el, style) || PURPLE,
          el: el
        });
      }
    }
    return out;
  }

  function geometries(cell) {
    if (!cell || !cell.querySelectorAll) return [];
    var segments = segmentBars(cell);
    if (segments.length) return segments;
    var rects = [];
    list(cell.querySelectorAll('div, span, img, p')).forEach(function (el) {
      if (!el.classList || el.classList.contains('fclm-direct-merged-bar') || el.classList.contains('fclm-direct-source-hidden')) return;
      var rect = rectBar(el, cell);
      if (!rect) return;
      rects.push({
        left: rect.left,
        width: rect.width,
        height: rect.height || 14,
        unit: 'px',
        color: colorOf(el, el.getAttribute('style') || ''),
        el: el
      });
    });
    var leaf = rects.filter(function (bar) {
      return !rects.some(function (other) {
        return other !== bar && bar.el.contains && bar.el.contains(other.el);
      });
    });
    if (leaf.length) return leaf;
    var imgs = imageBars(cell);
    if (imgs.length) return imgs;
    return boxBars(cell);
  }

  function isClockName(name) {
    var n = String(name || '').toLowerCase().replace(/[\s/_-]+/g, '');
    return n.indexOf('onclock') !== -1 || n.indexOf('offclock') !== -1 || n.indexOf('clockin') !== -1 || n.indexOf('clockout') !== -1 || n.indexOf('clockpaid') !== -1 || n.indexOf('clockunpaid') !== -1;
  }

  function looksLikeTimeDetails(table) {
    var clocks = 0;
    var paths = 0;
    list(table.querySelectorAll('tr')).forEach(function (row) {
      var name = cellText(columnCells(row).name);
      if (isClockName(name)) clocks += 1;
      if (name.indexOf('>') !== -1 || name.indexOf('♦') !== -1 || name.indexOf('\u2666') !== -1) paths += 1;
    });
    return clocks > 0 && paths > 1;
  }

  function tableIsGantt(table) {
    if (!table) return false;
    if (ganttCache && ganttCache.has(table)) return ganttCache.get(table);
    var yes = /gantt/i.test(String(table.className || ''));
    if (!yes && table.querySelector) {
      yes = !!table.querySelector('tr.function-seg, tr.clock-seg, tr[class*="function-seg"], tr[class*="clock-seg"]');
    }
    if (!yes) yes = looksLikeTimeDetails(table);
    if (ganttCache) ganttCache.set(table, yes);
    return yes;
  }

  function barColor(row) {
    var chart = columnCells(row).chart;
    var bars = geometries(chart || row);
    var fallback = '';
    for (var i = 0; i < bars.length; i++) {
      if (!bars[i].color) continue;
      if (isPurple(bars[i].color)) return bars[i].color;
      if (!fallback) fallback = bars[i].color;
    }
    return fallback;
  }

  function isWorkRow(row) {
    if (!row || String(row.tagName || '').toUpperCase() !== 'TR') return false;
    if (row.classList && row.classList.contains('fclm-direct-collapsed')) return false;
    var cls = String(row.className || '').toLowerCase();
    if (/\b(header|scale|legend)\b/.test(cls)) return false;
    var cols = columnCells(row);
    if (!cols.tds.length) return false;
    for (var i = 0; i < cols.tds.length; i++) {
      if (String(cols.tds[i].tagName || '').toUpperCase() === 'TH') return false;
    }
    var name = cellText(cols.name);
    if (isClockName(name) || /\bclock/.test(cls) || /\bon-clock\b|\boff-clock\b/.test(cls)) return false;
    if (/time\s*off\s*task/i.test(name) || /timeofftask|time-off-task/.test(cls)) return false;
    if (/\bindirect\b/.test(cls) || /\bindirect\b/i.test(name)) return false;
    if (/(exempt|low-?job|labor-?transfer|master-?job|break-?indirect)/.test(cls)) return false;
    var color = barColor(row);
    if (color && isPurple(color)) return true;
    if (/\bedited\b/.test(cls)) return false;
    if (/\bdirect\b/.test(cls)) return true;
    if (color && !isPurple(color)) return false;
    if (/function-seg|functionseg/.test(cls)) return true;
    var pathish = name.indexOf('>') !== -1 || name.indexOf('♦') !== -1 || name.indexOf('\u2666') !== -1;
    if (pathish && tableIsGantt(typeof row.closest === 'function' ? row.closest('table') : null)) return true;
    return false;
  }

  function dataRows(table) {
    return list(table.querySelectorAll('tr')).filter(function (row) {
      if (typeof row.closest !== 'function') return true;
      return row.closest('table') === table;
    });
  }

  function parseDurationMinutes(text) {
    var raw = String(text || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    if (!raw) return 0;
    if (raw.indexOf(':') !== -1) {
      var parts = raw.split(':').map(Number);
      if (parts.some(function (n) { return !isFinite(n); })) return 0;
      if (parts.length >= 3) return parts[0] * 60 + parts[1] + parts[2] / 60;
      if (parts.length === 2) return parts[0] + parts[1] / 60;
    }
    var n = parseFloat(raw.replace(/,/g, ''));
    return isFinite(n) ? n : 0;
  }

  function formatMinutes(total, sample) {
    var raw = String(sample || '');
    if (raw.indexOf(':') !== -1) {
      var pieces = raw.trim().split(':');
      if (pieces.length >= 3) {
        var whole = Math.round(total);
        var h = Math.floor(whole / 60);
        var m = whole % 60;
        return h + ':' + String(m).padStart(2, '0') + ':00';
      }
      var mins = Math.floor(total);
      var seconds = Math.round((total - mins) * 60);
      if (seconds === 60) {
        mins += 1;
        seconds = 0;
      }
      return mins + ':' + String(seconds).padStart(2, '0');
    }
    return (Math.round(total * 100) / 100).toFixed(2);
  }

  function readPref(key) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return null;
      return localStorage.getItem(key);
    } catch (err) { return null; }
  }

  function writePref(key, value) {
    try {
      if (typeof localStorage === 'undefined' || !localStorage) return;
      localStorage.setItem(key, value);
    } catch (err) { /* storage can be blocked */ }
  }

  function loadPrefs() {
    hideClock = readPref(CLOCK_KEY) === '1';
  }

  function isClockedInRow(row) {
    if (!row) return false;
    var cls = String(row.className || '').toLowerCase();
    var name = cellText(columnCells(row).name).toLowerCase().replace(/\s+/g, '');
    if (/off-clock|unpaid|un-paid/.test(cls) || /offclock|unpaid/.test(name)) return false;
    if (/on-clock/.test(cls)) return true;
    return name === 'onclock/paid';
  }

  function stampMs(text) {
    var raw = String(text || '');
    var md = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(raw);
    var tm = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(raw);
    if (!tm) return null;
    var year = 2000;
    var month = 0;
    var day = 1;
    if (md) {
      month = Number(md[1]) - 1;
      day = Number(md[2]);
      year = Number(md[3]);
      if (year < 100) year += 2000;
    }
    return new Date(year, month, day, Number(tm[1]), Number(tm[2]), Number(tm[3] || 0)).getTime();
  }

  function groupTimes(group) {
    var cursor = null;
    return group.map(function (row) {
      var cols = columnCells(row);
      var startText = cellText(cols.start);
      var endText = cellText(cols.end);
      var start = stampMs(startText);
      var end = stampMs(endText);
      if (cursor != null && start != null) {
        while (start + 1000 < cursor) start += 86400000;
      }
      if (start != null && end != null) {
        while (end + 1000 < start) end += 86400000;
      }
      if (end != null) cursor = end;
      else if (start != null) cursor = start;
      return { row: row, start: start, end: end, startText: startText, endText: endText };
    });
  }

  function setCellText(cell, value) {
    if (!cell) return;
    if (cellText(cell) === value) return;
    if (!cell.hasAttribute('data-fclm-html')) cell.setAttribute('data-fclm-html', cell.innerHTML);
    cell.textContent = value;
  }

  function hideNode(el, className) {
    if (!el) return;
    if (el.classList) el.classList.add(className);
    if (!el.hasAttribute('data-fclm-display')) el.setAttribute('data-fclm-display', (el.style && el.style.display) || '');
    if (el.style) el.style.display = 'none';
  }

  function showNode(el, className) {
    if (el.classList) el.classList.remove(className);
    if (el.style) el.style.display = el.getAttribute('data-fclm-display') || '';
    el.removeAttribute('data-fclm-display');
  }

  function splitPath(name) {
    var parts = String(name || '').split(/\s*[♦◆]\s*/).map(function (part) {
      return part.replace(/\s+/g, ' ').trim();
    }).filter(Boolean);
    return { prefix: parts[0] || '', suffix: parts.slice(1).join(' · ') };
  }

  function labelFor(names) {
    var prefixes = [];
    var suffixes = [];
    names.forEach(function (name) {
      var parsed = splitPath(name);
      if (parsed.prefix && prefixes.indexOf(parsed.prefix) === -1) prefixes.push(parsed.prefix);
      if (parsed.suffix && suffixes.indexOf(parsed.suffix) === -1) suffixes.push(parsed.suffix);
    });
    if (prefixes.length === 1 && suffixes.length) return prefixes[0] + ' · ' + suffixes.join(', ');
    var shown = names.slice(0, 3).map(function (name) {
      return String(name).replace(/\s*[♦◆]\s*/g, ' · ');
    }).join(' · ');
    return 'Direct work · ' + shown + (names.length > 3 ? ' +' + (names.length - 3) : '');
  }

  function withMinutes(geoms, minutes) {
    var totalW = geoms.reduce(function (sum, geom) { return sum + geom.width; }, 0) || 1;
    return geoms.map(function (geom) {
      var copy = {};
      for (var key in geom) copy[key] = geom[key];
      copy.minutes = minutes * (geom.width / totalW);
      return copy;
    });
  }

  function fillMissing(parts) {
    var anchor = null;
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].geoms.length && parts[i].minutes > 0 && stampMs(parts[i].startText) != null) {
        anchor = parts[i];
        break;
      }
    }
    if (!anchor) return;
    var anchorMs = stampMs(anchor.startText);
    var pxPerMs = anchor.geoms[0].width / (anchor.minutes * 60000);
    parts.forEach(function (part) {
      if (part.geoms.length) return;
      var ms = stampMs(part.startText);
      if (ms == null || !(part.minutes > 0)) return;
      part.geoms.push({
        left: anchor.geoms[0].left + (ms - anchorMs) * pxPerMs,
        width: part.minutes * 60000 * pxPerMs,
        height: anchor.geoms[0].height || 14,
        unit: anchor.geoms[0].unit || 'px',
        color: anchor.geoms[0].color || '',
        el: null,
        minutes: part.minutes
      });
    });
  }

  function unionBars(bars) {
    var sorted = bars.filter(function (bar) { return bar.width > 0; }).sort(function (a, b) { return a.left - b.left; });
    var out = [];
    sorted.forEach(function (bar) {
      var prev = out[out.length - 1];
      if (!prev) {
        out.push({
          left: bar.left,
          width: bar.width,
          height: bar.height,
          unit: bar.unit,
          color: bar.color,
          minutes: bar.minutes || 0
        });
        return;
      }
      var gap = bar.left - (prev.left + prev.width);
      var rate = prev.minutes > 0 ? prev.width / prev.minutes : 0;
      var gapMin = gap <= 0 ? 0 : (rate > 0 ? gap / rate : (gap <= 2 ? 0 : GAP_MINUTES + 1));
      if (gapMin <= GAP_MINUTES) {
        var end = Math.max(prev.left + prev.width, bar.left + bar.width);
        prev.width = end - prev.left;
        prev.minutes = (prev.minutes || 0) + (bar.minutes || 0);
        if (!prev.color && bar.color) prev.color = bar.color;
        prev.height = Math.max(prev.height || 0, bar.height || 0);
      } else {
        out.push({
          left: bar.left,
          width: bar.width,
          height: bar.height,
          unit: bar.unit,
          color: bar.color,
          minutes: bar.minutes || 0
        });
      }
    });
    return out;
  }

  function safeColor(color) {
    var c = String(color || '').replace(/!important/ig, '').trim();
    if (!c || /[;{}]|url\(/i.test(c) || !isPurple(c)) return PURPLE;
    return c;
  }

  function placeBar(doc, chart, spec, title) {
    var bar = doc.createElement('p');
    bar.className = 'time-segment fclm-direct-merged-bar direct';
    bar.setAttribute('title', title);
    var unit = spec.unit === '%' ? '%' : 'px';
    var left = Math.round(spec.left * 100) / 100;
    var minWidth = unit === '%' ? 0.02 : 2;
    var width = Math.max(minWidth, Math.round(spec.width * 100) / 100);
    bar.setAttribute('style',
      'position:absolute;top:1px;height:14px;margin:0;padding:0;' +
      'left:' + left + unit +
      ';width:' + width + unit +
      ';background:' + safeColor(spec.color) +
      ';border-radius:1px;z-index:2;');
    chart.appendChild(bar);
    return bar;
  }

  function mergeGroup(group, doc) {
    var stretchId = 's' + String(stretchSerial++);
    group.forEach(function (row) {
      if (row && row.setAttribute) row.setAttribute('data-fclm-stretch', stretchId);
    });
    var keeper = group[0];
    var keeperCols = columnCells(keeper);
    var chart = keeperCols.chart;
    var parts = group.map(function (row) {
      var cols = columnCells(row);
      return {
        row: row,
        cols: cols,
        name: cellText(cols.name),
        startText: cellText(cols.start),
        endText: cellText(cols.end),
        durationText: cellText(cols.duration),
        minutes: parseDurationMinutes(cellText(cols.duration)),
        geoms: geometries(cols.chart || chart).slice()
      };
    });
    fillMissing(parts);
    var bars = [];
    parts.forEach(function (part) {
      withMinutes(part.geoms, part.minutes).forEach(function (geom) { bars.push(geom); });
      part.geoms.forEach(function (geom) { hideNode(geom.el, 'fclm-direct-source-hidden'); });
    });
    var total = parts.reduce(function (sum, part) { return sum + part.minutes; }, 0);
    if (!bars.length && chart) {
      bars.push({
        left: 0,
        width: chartWidth(chart) || 180,
        height: 14,
        unit: 'px',
        color: PURPLE,
        minutes: total
      });
    }
    var titleLines = parts.slice(0, 24).map(function (part) {
      var when = part.startText && part.endText ? part.startText + ' – ' + part.endText : '';
      return [part.name, when, part.durationText].filter(Boolean).join(' · ');
    });
    if (parts.length > 24) titleLines.push('and ' + (parts.length - 24) + ' more');
    var title = titleLines.join('\n');
    if (chart && chart.style) {
      if (!chart.style.position || chart.style.position === 'static') chart.style.position = 'relative';
      if (!chart.style.minHeight) chart.style.minHeight = '18px';
    }
    unionBars(bars).forEach(function (spec) {
      if (chart) placeBar(doc, chart, spec, title);
    });
    group.slice(1).forEach(function (row) { hideNode(row, 'fclm-direct-collapsed'); });

    var times = groupTimes(group);
    var starts = times.filter(function (item) { return item.start != null; }).sort(function (a, b) { return a.start - b.start; });
    var ends = times.filter(function (item) { return item.end != null; }).sort(function (a, b) { return b.end - a.end; });
    setCellText(keeperCols.start, (starts[0] || times[0]).startText);
    setCellText(keeperCols.end, (ends[0] || times[times.length - 1]).endText);
    var sample = '';
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].durationText) {
        sample = parts[i].durationText;
        break;
      }
    }
    setCellText(keeperCols.duration, formatMinutes(total, sample || '0.00'));
    var names = [];
    parts.forEach(function (part) {
      if (part.name && names.indexOf(part.name) === -1) names.push(part.name);
    });
    if (names.length > 1) {
      setCellText(keeperCols.name, labelFor(names));
      if (keeperCols.name) keeperCols.name.setAttribute('title', names.join('\n'));
    }
  }

  function placeToolbar(table, doc) {
    var parent = table.parentNode;
    if (!parent || typeof parent.insertBefore !== 'function') return null;
    var bar = table.previousElementSibling;
    if (!bar || !bar.classList || !bar.classList.contains('fclm-condense-direct-toolbar')) {
      bar = doc.createElement('div');
      bar.className = 'fclm-condense-direct-toolbar';
      parent.insertBefore(bar, table);
    }
    return bar;
  }

  function applyClockVisibility(table) {
    dataRows(table).forEach(function (row) {
      if (!isClockedInRow(row) || !row.classList) return;
      if (hideClock) row.classList.add('fclm-clock-hidden');
      else row.classList.remove('fclm-clock-hidden');
    });
  }

  function syncClockButtons(doc) {
    if (!doc || !doc.querySelectorAll) return;
    list(doc.querySelectorAll('.fclm-clock-toggle')).forEach(function (el) {
      el.textContent = hideClock ? 'Show clocked-in rows' : 'Hide clocked-in rows';
    });
  }

  function publishClock(doc) {
    findTables(doc).forEach(function (table) {
      applyClockVisibility(table);
    });
    syncClockButtons(doc);
  }

  function addClockControl(bar, doc) {
    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'fclm-clock-toggle';
    button.textContent = hideClock ? 'Show clocked-in rows' : 'Hide clocked-in rows';
    button.setAttribute('style', 'font:inherit;padding:4px 8px;cursor:pointer;');
    button.addEventListener('click', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      hideClock = !hideClock;
      writePref(CLOCK_KEY, hideClock ? '1' : '0');
      publishClock(doc);
    });
    bar.appendChild(button);
  }

  function ensureControls(table, doc) {
    if (!doc) return;
    var bar = placeToolbar(table, doc);
    if (!bar) return;
    if (!bar.querySelector('.fclm-clock-toggle')) addClockControl(bar, doc);
  }

  function applyChartChrome(table) {
    if (!table) return;
    var doc = table.ownerDocument || (typeof document !== 'undefined' ? document : null);
    ensureControls(table, doc);
    applyClockVisibility(table);
  }

  function renderToolbar(table, doc, info) {
    var bar = placeToolbar(table, doc);
    if (!bar) return;
    bar.innerHTML = '';
    bar.setAttribute('style', 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:6px 0 8px;font:13px Arial,sans-serif;');
    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'fclm-condense-direct-toggle';
    button.textContent = info.expanded ? 'Condense work rows' : 'Show each path';
    button.setAttribute('style', 'font:inherit;padding:4px 8px;cursor:pointer;');
    button.addEventListener('click', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      if (table.getAttribute('data-fclm-condense-mode') === 'expanded') {
        table.removeAttribute('data-fclm-condense-mode');
        condenseTable(table);
        return;
      }
      restoreTable(table);
      table.setAttribute('data-fclm-condense-mode', 'expanded');
      renderToolbar(table, doc, { expanded: true });
    });
    var note = doc.createElement('span');
    note.className = 'fclm-condense-direct-note';
    note.textContent = info.expanded
      ? 'Showing every path row.'
      : 'Collapsed ' + info.from + ' work rows into ' + info.stretches + '. A clock, indirect, or time-off-task row still starts a new one.';
    bar.appendChild(button);
    bar.appendChild(note);
    ensureControls(table, doc);
  }

  function condenseTable(table) {
    if (!table || table.getAttribute('data-fclm-condense-mode') === 'expanded') return { hidden: 0, stretches: 0 };
    var doc = table.ownerDocument || (typeof document !== 'undefined' ? document : null);
    var groups = [];
    var current = [];
    dataRows(table).forEach(function (row) {
      if (isWorkRow(row)) current.push(row);
      else if (current.length) {
        groups.push(current);
        current = [];
      }
    });
    if (current.length) groups.push(current);
    var merges = groups.filter(function (group) { return group.length > 1; });
    if (!merges.length) {
      applyChartChrome(table);
      return { hidden: 0, stretches: 0 };
    }
    var hidden = 0;
    merges.forEach(function (group) {
      hidden += group.length - 1;
      mergeGroup(group, doc);
    });
    renderToolbar(table, doc, { expanded: false, from: hidden + merges.length, stretches: merges.length });
    applyChartChrome(table);
    return { hidden: hidden, stretches: merges.length };
  }

  function restoreTable(table) {
    if (!table) return;
    list(table.querySelectorAll('tr.fclm-direct-collapsed')).forEach(function (row) {
      showNode(row, 'fclm-direct-collapsed');
    });
    list(table.querySelectorAll('.fclm-direct-merged-bar')).forEach(function (el) {
      if (typeof el.remove === 'function') el.remove();
    });
    list(table.querySelectorAll('.fclm-direct-source-hidden')).forEach(function (el) {
      showNode(el, 'fclm-direct-source-hidden');
    });
    list(table.querySelectorAll('[data-fclm-html]')).forEach(function (cell) {
      cell.innerHTML = cell.getAttribute('data-fclm-html');
      cell.removeAttribute('data-fclm-html');
    });
    applyChartChrome(table);
  }

  function findTables(doc) {
    var root = doc || document;
    var found = [];
    var seen = [];
    function add(table) {
      if (!table || seen.indexOf(table) !== -1) return;
      if (String(table.tagName || '').toUpperCase() !== 'TABLE') return;
      seen.push(table);
      found.push(table);
    }
    list(root.querySelectorAll('table')).forEach(function (table) {
      if (/gantt/i.test(String(table.className || ''))) add(table);
      else if (table.querySelector && table.querySelector('tr.function-seg, tr.clock-seg, tr[class*="function-seg"], tr[class*="clock-seg"]')) add(table);
      else if (looksLikeTimeDetails(table)) add(table);
    });
    return found;
  }

  function clip(value, max) {
    var text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    if (text.length <= max) return text;
    return text.slice(0, max) + '...';
  }

  function pageHref(doc) {
    try {
      if (doc && doc.defaultView && doc.defaultView.location && doc.defaultView.location.href) return String(doc.defaultView.location.href);
    } catch (err) { /* location can be blocked */ }
    try {
      if (typeof location !== 'undefined' && location && location.href) return String(location.href);
    } catch (err2) { /* keep the document URL */ }
    return String((doc && doc.URL) || '');
  }

  function pageWantsDebug(doc) {
    if (!doc || !doc.querySelector) return false;
    if (/timeDetails|ppaTimeDetails/i.test(pageHref(doc))) return true;
    return !!doc.querySelector('table.ganttChart, table[class*="gantt"], tr.function-seg, tr.clock-seg, tr[class*="function-seg"], tr[class*="clock-seg"]');
  }

  function describeChart(cell) {
    if (!cell) return '(no chart cell)';
    var nodes = list(cell.querySelectorAll('div, span, img, p, .time-segment'));
    nodes.sort(function (a, b) {
      var aMerged = a.classList && a.classList.contains('fclm-direct-merged-bar') ? 0 : 1;
      var bMerged = b.classList && b.classList.contains('fclm-direct-merged-bar') ? 0 : 1;
      return aMerged - bMerged;
    });
    nodes = nodes.slice(0, 12);
    if (!nodes.length) return 'html=' + clip(cell.innerHTML, 400);
    return nodes.map(function (el) {
      var bg = colorOf(el, el.getAttribute('style') || '');
      return el.tagName +
        ' class=' + clip(el.className, 80) +
        ' style=' + clip(el.getAttribute('style'), 180) +
        ' w=' + (el.getAttribute('width') || '') +
        ' h=' + (el.getAttribute('height') || '') +
        ' title=' + clip(el.getAttribute('title'), 80) +
        ' bg=' + (bg || '');
    }).join(' || ');
  }

  function legendLines(doc) {
    var wanted = {
      'ClockIn/Paid': true,
      'ClockUnpaid': true,
      'Direct Function': true,
      'Direct Job': true,
      'Indirect Function': true,
      'Time Off Task': true,
      'Edited Function': true
    };
    var lines = [];
    if (!doc.querySelectorAll) return lines;
    list(doc.querySelectorAll('div, span, td, li, label, a')).forEach(function (el) {
      if (lines.length >= 16) return;
      var label = cellText(el);
      if (!wanted[label]) return;
      var swatch = el.previousElementSibling;
      lines.push('legend ' + label +
        ' class=' + clip(el.className, 80) +
        ' style=' + clip(el.getAttribute && el.getAttribute('style'), 80) +
        ' prevClass=' + clip(swatch && swatch.className, 60) +
        ' prevStyle=' + clip(swatch && swatch.getAttribute && swatch.getAttribute('style'), 100));
    });
    return lines;
  }

  function cssHints(doc) {
    var lines = [];
    var sheets = doc && doc.styleSheets;
    if (!sheets) return lines;
    for (var i = 0; i < sheets.length && lines.length < 30; i++) {
      var rules = null;
      try { rules = sheets[i].cssRules; } catch (err) { continue; }
      if (!rules) continue;
      for (var r = 0; r < rules.length && lines.length < 30; r++) {
        var css = rules[r] && rules[r].cssText;
        if (css && /gantt|function-seg|clock-seg|\.direct|directFunction/i.test(css)) lines.push(clip(css, 240));
      }
    }
    return lines;
  }

  function debugReport(doc) {
    var lines = ['FCLM Condense Direct Rows debug 1.0.9'];
    lines.push('url: ' + pageHref(doc));
    lines.push('title: ' + clip(doc && doc.title, 160));
    legendLines(doc).forEach(function (line) { lines.push(line); });
    var hints = cssHints(doc);
    if (hints.length) {
      lines.push('css:');
      hints.forEach(function (line) { lines.push('  ' + line); });
    }
    var tables = findTables(doc);
    lines.push('gantt tables: ' + tables.length);
    tables.forEach(function (table, index) {
      var rows = dataRows(table);
      var collapsed = rows.filter(function (row) {
        return row.classList && row.classList.contains('fclm-direct-collapsed');
      }).length;
      lines.push('');
      lines.push('table ' + index + ' class=' + clip(table.className, 180));
      lines.push('rows: ' + rows.length + ' collapsed: ' + collapsed);
      var runs = [];
      var current = 0;
      rows.forEach(function (row, rowIndex) {
        var collapsedRow = row.classList && row.classList.contains('fclm-direct-collapsed');
        var work = isWorkRow(row) || collapsedRow;
        if (work && !collapsedRow) current += 1;
        else if (collapsedRow) current += 1;
        else if (current) {
          runs.push(current);
          current = 0;
        }
        if (rowIndex >= 50) return;
        var cols = columnCells(row);
        lines.push('[' + rowIndex + '] class=' + clip(row.className, 200) + ' work=' + (work ? 'yes' : 'no'));
        lines.push('  cells: ' + cols.tds.map(function (td, cellIndex) {
          return cellIndex + ':' + clip(td.className, 40) + '=' + clip(cellText(td), 70);
        }).join(' | '));
        lines.push('  bars: ' + describeChart(cols.chart));
        if (rowIndex < 2 && row.outerHTML) lines.push('  html: ' + clip(row.outerHTML, 600));
      });
      if (current) runs.push(current);
      if (rows.length > 50) lines.push('... ' + (rows.length - 50) + ' more rows');
      lines.push('consecutive work runs: ' + (runs.join(', ') || 'none'));
    });
    if (!tables.length) {
      lines.push('no gantt table found');
      lines.push('body: ' + clip(doc.body && (doc.body.innerText || doc.body.textContent), 600));
    }
    return lines.join('\n');
  }

  function whomstInstalled(doc) {
    if (!doc || !doc.querySelectorAll) return false;
    var styles = doc.querySelectorAll('style');
    for (var i = 0; i < styles.length; i++) {
      var css = String(styles[i].textContent || '');
      if (css.indexOf('.editor-name') !== -1 && css.indexOf('.edit-history-select') !== -1) return true;
    }
    if (doc.querySelector('.editor-name, .edit-history-select, .previous-bucket')) return true;
    var headers = doc.querySelectorAll('th');
    var editedBy = false;
    var previous = false;
    for (var h = 0; h < headers.length; h++) {
      var label = String(headers[h].textContent || '').replace(/\s+/g, ' ').trim();
      if (label === 'Edited by') editedBy = true;
      if (label === 'Previous Bucket') previous = true;
    }
    return editedBy && previous;
  }

  function lockPage(doc) {
    var root = doc.documentElement || doc.body;
    if (!root || (root.getAttribute && root.getAttribute('data-fclm-whomst-lock'))) return;
    if (root.setAttribute) root.setAttribute('data-fclm-whomst-lock', '1');
    if (doc.body && doc.body.style) doc.body.style.overflow = 'hidden';
    if (doc.documentElement && doc.documentElement.style) doc.documentElement.style.overflow = 'hidden';
    function trap(event) {
      var key = event && event.key ? String(event.key) : '';
      if (key === 'F5') return;
      if (event && (event.ctrlKey || event.metaKey) && (key === 'r' || key === 'R')) return;
      if (event && event.preventDefault) event.preventDefault();
      if (event && event.stopPropagation) event.stopPropagation();
    }
    var types = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'contextmenu', 'submit', 'touchstart'];
    [doc, doc.documentElement, doc.body].forEach(function (host) {
      if (!host || !host.addEventListener) return;
      types.forEach(function (type) { host.addEventListener(type, trap, true); });
    });
  }

  function showWhomstBlock(doc) {
    if (!doc || !doc.body) return;
    if (doc.getElementById && doc.getElementById('fclm-whomst-block')) return;
    lockPage(doc);
    var wall = doc.createElement('div');
    wall.id = 'fclm-whomst-block';
    wall.setAttribute('id', 'fclm-whomst-block');
    wall.setAttribute('role', 'alertdialog');
    wall.setAttribute('aria-modal', 'true');
    wall.setAttribute('tabindex', '-1');
    wall.setAttribute('style',
      'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;' +
      'background:#0f172a;overflow:auto;padding:24px;box-sizing:border-box;' +
      'font:18px/1.45 Arial,sans-serif;');
    var card = doc.createElement('div');
    card.setAttribute('style',
      'max-width:720px;margin:24px auto;background:#fff;color:#0f172a;' +
      'border:4px solid #b91c1c;border-radius:12px;padding:24px 28px;box-sizing:border-box;');
    var kicker = doc.createElement('div');
    kicker.textContent = 'STOP';
    kicker.setAttribute('style', 'font-size:40px;font-weight:800;color:#b91c1c;letter-spacing:1px;');
    var oldName = 'Whomst edited & Shift Code Display';
    var newName = 'FCLM Condense Direct Rows';
    function rich(tag, parts, style) {
      var el = doc.createElement(tag);
      if (style) el.setAttribute('style', style);
      parts.forEach(function (part) {
        var boldWord = part.kind === 'bold' || part.kind === 'green' || part.kind === 'grey';
        var node = doc.createElement(boldWord ? 'strong' : 'span');
        node.textContent = part.text;
        if (part.kind === 'green') node.setAttribute('style', 'color:#15803d;');
        if (part.kind === 'grey' || part.kind === 'muted') node.setAttribute('style', 'color:#6b7280;');
        el.appendChild(node);
      });
      return el;
    }
    function plain(text) { return { kind: 'text', text: text }; }
    function bold(text) { return { kind: 'bold', text: text }; }
    function green(text) { return { kind: 'green', text: text }; }
    function grey(text) { return { kind: 'grey', text: text }; }
    function muted(text) { return { kind: 'muted', text: text }; }
    var title = doc.createElement('h1');
    title.textContent = 'Two scripts are on. This page will not work.';
    title.setAttribute('style', 'font-size:26px;line-height:1.3;margin:8px 0 12px;');
    var lead = rich('p', [
      plain('You have '), bold(newName), plain(' and '), bold(oldName),
      plain(' both turned on. They break each other. You cannot click anything on this page until '),
      bold(oldName), plain(' is turned off.')
    ], 'margin:0 0 16px;font-size:18px;');
    var how = doc.createElement('p');
    how.textContent = 'Do these steps in order. Do not skip a step.';
    how.setAttribute('style', 'margin:0 0 8px;font-weight:700;font-size:18px;');
    var steps = doc.createElement('ol');
    steps.setAttribute('style', 'margin:0;padding-left:28px;font-size:18px;');
    var stepStyle = 'margin:0 0 10px;';
    steps.appendChild(rich('li', [
      plain('Tampermonkey is in the top right of Firefox. Click it. If it is in the puzzle-piece icon, click that, then click Tampermonkey.')
    ], stepStyle));
    steps.appendChild(rich('li', [plain('Find '), bold(oldName), plain('.')], stepStyle));
    steps.appendChild(rich('li', [
      plain('Click its switch so it turns off. '), green('GREEN'), plain(' is on. '),
      grey('GREY'), plain(' is '), muted('off'), plain('.')
    ], stepStyle));
    steps.appendChild(rich('li', [plain('Leave '), bold(newName), plain(' on.')], stepStyle));
    steps.appendChild(rich('li', [plain('Refresh the tab.')], stepStyle));
    steps.appendChild(rich('li', [plain('If this box is still there, start again at step 1.')], stepStyle));
    card.appendChild(kicker);
    card.appendChild(title);
    card.appendChild(lead);
    card.appendChild(how);
    card.appendChild(steps);
    wall.appendChild(card);
    doc.body.appendChild(wall);
    if (wall.focus) {
      try { wall.focus(); } catch (err) { /* focus is optional */ }
    }
  }

  function ensureStyle(doc) {
    if (!doc || !doc.createElement) return;
    if (doc.getElementById && doc.getElementById('fclm-condense-direct-style')) return;
    var style = doc.createElement('style');
    style.id = 'fclm-condense-direct-style';
    style.textContent = [
      'tr.fclm-direct-collapsed{display:none !important}',
      'tr.fclm-clock-hidden{display:none !important}',
      '.fclm-direct-source-hidden{display:none !important}',
      'td.time-sgement-holder, td.time-segment-holder{position:relative}',
      'td.fclm-edit-cell{font-size:11px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle}',
      'select.fclm-edit-when{max-width:160px;font:11px Arial,sans-serif}',
      'p.time-segment.fclm-direct-merged-bar{box-sizing:border-box;position:absolute;top:1px;height:14px;margin:0;padding:0;background:#9900cc;z-index:2}'
    ].join('\n');
    var parent = doc.head || doc.documentElement;
    if (parent && parent.appendChild) parent.appendChild(style);
  }

  var SHIFT_DAYS = {
    DA: '(Sun-W)', DB: '(W-Sat)', DC: '(M/Tu/Th/F)', DE: '(M-F)', DF: '(M-Th)', DG: '(Sun-Th)',
    DH: '(F-M)', DI: '(Sun/M/Th/F)', DJ: '(Sun/M/Tu/Th)', DK: '(Tu-F)', DL: '(Sat-Tu)', DM: '(Tu-Sat)',
    DN: '(Th-Sun)', DO: '(Th-M)', DP: '(Sun/M/W/Th)', DQ: '(M/Tu/F/Sat)', DR: '(Sun/M/Tu/F)', DS: '(W-Sun)',
    DT: '(Sat-W)', DU: '(Sun/Tu/Th/F)', DV: '(Sat/Sun/Tu/W)', DW: '(F-Tu)', DX: '(M/Th/F/Sat)', DY: '(Tu/W/F/Sat)',
    DZ: '(M/W/F/Sat)', NA: '(Sun-W)', NB: '(W-Sat)', NC: '(M/Tu/Th/F)', NE: '(M-F)', NF: '(M-Th)', NG: '(Sun-Th)',
    NH: '(F-M)', NI: '(Sun/M/Th/F)', NJ: '(Sun/M/Tu/Th)', NK: '(Tu-F)', NL: '(Sat-Tu)', NM: '(Tu-Sat)',
    NN: '(Th-Sun)', NO: '(Th-M)', NP: '(Sun/M/W/Th)', NQ: '(M/Tu/F/Sat)', NR: '(Sun/M/Tu/F)', NS: '(W-Sun)',
    NT: '(Sat-W)', NU: '(Sun/Tu/Th/F)', NV: '(Sat/Sun/Tu/W)', NW: '(F-Tu)', NX: '(M/Th/F/Sat)', NY: '(Tu/W/F/Sat)',
    NZ: '(M/W/F/Sat)', PT101: '(Sat-Sun)', PT106: '(Sat-Sun)', PT240: '(M-F)', PT587: '(M-F)',
    PT649: '(Sun/W/Th/F/Sat)', PT650: '(Sun/M/Th/F/Sat)', PT1212: '(Sun-Th)', PT1213: '(Tu-Sat)', PT1239: '(Sun-Th)',
    PT1240: '(Tu-Sat)', PT1249: '(Sun/M/F/Sat)', PT1366: '(Sun-Th)', PT1367: '(Tu-Sat)', PT1757: '(Tu-Sat)',
    PT1904: '(Sun-Th)', PT1928: '(Tu-Sat)', PT2123: '(Sun/M/Tu/W/Sat)', PT2674: '(Sun/M/Th/F/Sat)',
    PT2675: '(Sun/M/Tu/F/Sat)', PT2676: '(Sun/M/Tu/W/Sat)', PT3056: '(Sun-Th)', PT3057: '(Tu-Sat)',
    PT4066: '(M-F)', PT5977: '(Sun/W/Th/F/Sat)', PT5981: '(Sun/W/Th/F/Sat)', PT6473: '(Sun/W/Th/F/Sat)',
    PT7691: '(Sun/M/Th/F/Sat)', PT7692: '(Sun/M/Tu/F/Sat)', PT7693: '(Sun/M/Tu/W/Sat)', PT7694: '(Sun/M/Tu/F/Sat)',
    PT7695: '(Sun/M/Th/S/Sat)', PT7696: '(Sun/W/Th/F/Sat)', PT7697: '(Tu/W/Th/F/Sat)', PT7698: '(M-F)',
    PT7699: '(Sun-Th)', PT7702: '(Sun/M/Th/F/Sat)', PT7703: '(Sun/M/Tu/F/Sat)', PT8014: '(Sun/M/Tu/F/Sat)',
    PT8016: '(Sun/M/Tu/W/Sat)', PT8017: '(Sun-Th)', PT8021: '(Sun/M/Tu/F/Sat)', PT8022: '(Sun/M/Tu/W/Sat)',
    PT8023: '(M-F)', PT8024: '(Sun/M/Th/F/Sat)', PT8499: '(Sun/W/Th/F/S)', PT8502: '(Sun/M/Tu/Wed/Sat)',
    PT10354: '(Sun/M/Tu/F/Sat)', NPT7959: '(M-F)', NPT7960: '(Sun/W/Th/F/Sat)', NPT7961: '(Sun/M/Th/F/Sat)',
    NPT7962: '(Sun/M/Tu/W/Sat)', RT678: '(Th-Sat)', RT677: '(Th-Sat)', FLEXPT: '(PT Flex 5hr)',
    FLEXRT: '(RT Flex 30hr)', FLEXFT: '(RT Flex 40hr)', AAAA: '(Variable)', AAAAt: '(CA Variable)',
    ACCOM: '(Accommodated Schedule)'
  };

  function pad2(value) {
    var text = String(value);
    return text.length < 2 ? '0' + text : text;
  }

  function shiftDays(text) {
    var token = String(text || '').trim().split(/\s+/)[0].split('-')[0];
    if (!token) return '';
    if (SHIFT_DAYS[token]) return SHIFT_DAYS[token];
    var letters = token.replace(/[0-9]/g, '');
    return SHIFT_DAYS[letters] || '';
  }

  function annotateShifts(doc) {
    if (!doc || !doc.querySelectorAll) return;
    list(doc.querySelectorAll('dt')).forEach(function (dt) {
      if (cellText(dt) !== 'Shift') return;
      var dd = dt.nextElementSibling;
      if (!dd || (dd.getAttribute && dd.getAttribute('data-fclm-shift'))) return;
      var original = cellText(dd);
      var days = shiftDays(original);
      if (!days) return;
      if (dd.setAttribute) dd.setAttribute('data-fclm-shift', '1');
      dd.textContent = days + ' ' + original;
    });
  }

  function pageParams(doc) {
    var href = pageHref(doc);
    var query = href.split('?')[1] || '';
    var out = {};
    query.split('&').forEach(function (pair) {
      if (!pair) return;
      var bits = pair.split('=');
      var key = '';
      var value = '';
      try { key = decodeURIComponent(bits[0] || ''); } catch (err) { key = bits[0] || ''; }
      try { value = decodeURIComponent((bits[1] || '').replace(/\+/g, ' ')); } catch (err2) { value = bits[1] || ''; }
      if (key) out[key] = value;
    });
    return out;
  }

  function labeledValue(doc, label) {
    var found = '';
    list(doc.querySelectorAll('dt')).forEach(function (dt) {
      if (found || cellText(dt) !== label) return;
      found = cellText(dt.nextElementSibling).split('Copy')[0].trim();
    });
    return found;
  }

  function auditTarget(doc) {
    var params = pageParams(doc);
    var employeeId = params.employeeId || labeledValue(doc, 'Emp ID');
    var fc = params.warehouseId || '';
    if (!fc) {
      var location = labeledValue(doc, 'Location');
      fc = location.split('(')[0].trim().split(/\s+/)[0] || '';
    }
    var start = '';
    var end = '';
    var startMatch = /^(\d{4}-\d{2}-\d{2})/.exec(params.startTime || '');
    var endMatch = /^(\d{4}-\d{2}-\d{2})/.exec(params.endTime || '');
    if (startMatch) start = startMatch[1];
    if (endMatch) end = endMatch[1];
    var year = start ? start.slice(0, 4) : '';
    return { employeeId: employeeId, fc: fc, start: start, end: end, year: year };
  }

  function normalizeStamp(text, year) {
    var raw = String(text || '').trim();
    var dash = /^(\d{1,2})\/(\d{1,2})-(\d{1,2}):(\d{2}):(\d{2})/.exec(raw);
    if (dash) {
      return (year || '2000') + '/' + pad2(dash[1]) + '/' + pad2(dash[2]) + ' ' + pad2(dash[3]) + ':' + dash[4] + ':' + dash[5];
    }
    var full = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(raw);
    if (full) {
      var y = Number(full[3]);
      if (y < 100) y += 2000;
      return y + '/' + pad2(full[1]) + '/' + pad2(full[2]) + ' ' + pad2(full[4]) + ':' + full[5] + ':' + pad2(full[6] || '0');
    }
    return canonStamp(raw);
  }

  function canonStamp(text) {
    var match = /(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})/.exec(String(text || ''));
    if (!match) return '';
    return match[1] + '/' + pad2(match[2]) + '/' + pad2(match[3]) + ' ' + pad2(match[4]) + ':' + match[5] + ':' + match[6];
  }

  function bucketText(code, desc) {
    var token = String(code || '').trim();
    if (!token && !desc) return 'Original';
    if (token === '[100]' || token === '[0]') return 'BB / TOT';
    return [token, String(desc || '').trim()].filter(Boolean).join(' ');
  }

  function isEditedRow(row) {
    return /(^|\s)edited(\s|$)/i.test(String(row && row.className || ''));
  }

  function auditsFromRowList(rows) {
    var out = [];
    list(rows).forEach(function (row) {
      var tds = list(row.children).filter(function (el) {
        return String(el.tagName || '').toUpperCase() === 'TD';
      });
      if (tds.length < 9) return;
      [3, 4, 8].forEach(function (index) {
        var time = cellText(tds[index]);
        if (time.length > 4) tds[index].textContent = time.slice(0, -4);
      });
      out.push({
        editedTime: cellText(tds[3]),
        code: cellText(tds[5]),
        desc: cellText(tds[6]),
        editor: cellText(tds[7]),
        when: cellText(tds[8])
      });
    });
    return out;
  }

  function parseAuditHtml(html) {
    if (typeof DOMParser !== 'function') return [];
    var doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    var rows = doc.querySelectorAll ? doc.querySelectorAll('#auditDetails tr') : [];
    return auditsFromRowList(rows);
  }

  function headerRow(table) {
    var rows = dataRows(table);
    for (var i = 0; i < rows.length; i++) {
      if (/totSummary/i.test(String(rows[i].className || ''))) continue;
      var heads = childCells(rows[i]).filter(function (cell) {
        return String(cell.tagName || '').toUpperCase() === 'TH';
      });
      if (heads.length >= 3) return rows[i];
    }
    return null;
  }

  function ensureEditHeaders(table, doc) {
    var header = headerRow(table);
    if (!header || header.querySelector('.fclm-edit-head')) return;
    ['Edited by', 'Was', 'When'].forEach(function (label) {
      var th = doc.createElement('th');
      th.className = 'fclm-edit-head';
      th.textContent = label;
      header.appendChild(th);
    });
  }

  function ensureEditCells(row, doc) {
    var found = row.querySelectorAll ? row.querySelectorAll('td.fclm-edit-cell') : [];
    if (found.length >= 3) return list(found);
    var made = [];
    ['editor', 'before', 'when'].forEach(function (name) {
      var td = doc.createElement('td');
      td.className = 'fclm-edit-cell fclm-edit-' + name;
      row.appendChild(td);
      made.push(td);
    });
    return made;
  }

  function sortEdits(matches) {
    return matches.slice().sort(function (a, b) {
      return canonStamp(b.when).localeCompare(canonStamp(a.when));
    });
  }

  function fillEditCells(row, doc, matches) {
    var cells = ensureEditCells(row, doc);
    var editorCell = cells[0];
    var beforeCell = cells[1];
    var whenCell = cells[2];
    editorCell.textContent = '';
    beforeCell.textContent = '';
    whenCell.textContent = '';
    if (!matches.length) {
      editorCell.textContent = 'No audit row';
      return;
    }
    function show(index) {
      var current = matches[index] || matches[0];
      var older = matches[index + 1];
      editorCell.textContent = current.editor || 'Unknown';
      beforeCell.textContent = older ? bucketText(older.code, older.desc) : 'Original';
      editorCell.setAttribute('title', editorCell.textContent);
      beforeCell.setAttribute('title', beforeCell.textContent);
    }
    show(0);
    if (matches.length === 1) {
      whenCell.textContent = matches[0].when || '';
      whenCell.setAttribute('title', whenCell.textContent);
      return;
    }
    var select = doc.createElement('select');
    select.className = 'fclm-edit-when';
    matches.forEach(function (item, index) {
      var option = doc.createElement('option');
      option.value = String(index);
      option.textContent = (item.when || '') + ' - ' + (item.editor || '');
      select.appendChild(option);
    });
    select.addEventListener('change', function () {
      show(parseInt(select.value, 10) || 0);
    });
    whenCell.appendChild(select);
  }

  function paintEdits(doc, audits) {
    var year = auditTarget(doc).year;
    if (!year && audits && audits[0]) {
      var fromAudit = /^(\d{4})/.exec(canonStamp(audits[0].editedTime));
      if (fromAudit) year = fromAudit[1];
    }
    findTables(doc).forEach(function (table) {
      var rows = dataRows(table);
      var any = false;
      var byStretch = {};
      rows.forEach(function (row) {
        if (!isEditedRow(row)) return;
        any = true;
        var stamp = canonStamp(normalizeStamp(cellText(columnCells(row).start), year));
        var matches = sortEdits(audits.filter(function (item) {
          return canonStamp(item.editedTime) === stamp;
        }));
        fillEditCells(row, doc, matches);
        var id = row.getAttribute ? row.getAttribute('data-fclm-stretch') : '';
        if (!id) return;
        byStretch[id] = (byStretch[id] || []).concat(matches);
      });
      Object.keys(byStretch).forEach(function (id) {
        var keeper = null;
        rows.forEach(function (row) {
          if (keeper) return;
          if (!row.getAttribute || row.getAttribute('data-fclm-stretch') !== id) return;
          if (row.classList && row.classList.contains('fclm-direct-collapsed')) return;
          keeper = row;
        });
        if (!keeper) return;
        var combined = sortEdits(byStretch[id]);
        var seen = {};
        combined = combined.filter(function (item) {
          var key = item.editor + '|' + item.when + '|' + item.editedTime;
          if (seen[key]) return false;
          seen[key] = true;
          return true;
        });
        if (combined.length) fillEditCells(keeper, doc, combined);
      });
      if (any) ensureEditHeaders(table, doc);
    });
  }

  function loadEdits(doc) {
    var tables = findTables(doc).filter(function (table) {
      return dataRows(table).some(isEditedRow) && table.getAttribute('data-fclm-edits') !== '1';
    });
    if (!tables.length || typeof fetch !== 'function') return;
    var info = auditTarget(doc);
    if (!info.employeeId || !info.fc || !info.start || !info.end) {
      tables.forEach(function (table) {
        table.setAttribute('data-fclm-edits', '1');
        dataRows(table).forEach(function (row) {
          if (!isEditedRow(row)) return;
          var cells = ensureEditCells(row, doc);
          cells[0].textContent = 'Edit history unavailable';
        });
          ensureEditHeaders(table, doc);
      });
      return;
    }
    tables.forEach(function (table) { table.setAttribute('data-fclm-edits', '1'); });
    var origin = 'https://fclm-portal.amazon.com';
    var host = /^(https?:\/\/[^/]+)/.exec(pageHref(doc));
    if (host && /amazon/i.test(host[1])) origin = host[1];
    var url = origin + '/reports/audit/timeOnTask?reportFormat=HTML&warehouseId=' +
      encodeURIComponent(info.fc) + '&startDate=' + encodeURIComponent(info.start) +
      '&endDate=' + encodeURIComponent(info.end) + '&employeeId=' + encodeURIComponent(info.employeeId);
    fetch(url, { method: 'GET', credentials: 'include', headers: { 'Accept': 'text/html' } })
      .then(function (response) {
        if (!response.ok) throw new Error('audit ' + response.status);
        return response.text();
      })
      .then(function (html) { paintEdits(doc, parseAuditHtml(html)); })
      .catch(function () {
        tables.forEach(function (table) {
          dataRows(table).forEach(function (row) {
            if (!isEditedRow(row)) return;
            var cells = ensureEditCells(row, doc);
            if (!cellText(cells[0])) cells[0].textContent = 'Edit history unavailable';
          });
          ensureEditHeaders(table, doc);
        });
      });
  }

  function copyText(doc, text) {
    function fallback() {
      var area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('style', 'position:fixed;left:-9999px;top:0');
      (doc.body || doc.documentElement).appendChild(area);
      if (area.select) area.select();
      var ok = false;
      try { ok = !!(doc.execCommand && doc.execCommand('copy')); } catch (err) { ok = false; }
      if (area.remove) area.remove();
      if (!ok) return Promise.reject(new Error('copy failed'));
      return Promise.resolve();
    }
    var nav = typeof navigator !== 'undefined' ? navigator : null;
    if (nav && nav.clipboard && nav.clipboard.writeText) {
      try {
        var pending = nav.clipboard.writeText(text);
        if (pending && pending.catch) return pending.catch(function () { return fallback(); });
        return Promise.resolve();
      } catch (err) { return fallback(); }
    }
    return fallback();
  }

  function installDebug(doc) {
    if (!doc || !doc.body || !pageWantsDebug(doc)) return;
    if (doc.getElementById && doc.getElementById('fclm-condense-debug')) return;
    var button = doc.createElement('button');
    button.id = 'fclm-condense-debug';
    button.type = 'button';
    button.className = 'fclm-condense-debug';
    button.textContent = 'Copy debug';
    button.setAttribute('title', 'Copy how this Time Details chart is built');
    button.setAttribute('style',
      'position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:2147483646;' +
      'padding:6px 12px;font:600 13px Arial,sans-serif;color:#fff;background:#7b2cbf;' +
      'border:0;border-radius:999px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25);');
    button.addEventListener('click', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      var report = debugReport(doc);
      button.textContent = 'Copying...';
      copyText(doc, report).then(function () {
        button.textContent = 'Copied';
      }).catch(function () {
        button.textContent = 'Copy failed';
      });
      setTimeout(function () { button.textContent = 'Copy debug'; }, 1600);
    });
    doc.body.appendChild(button);
  }

  function scan(doc) {
    if (whomstInstalled(doc)) {
      showWhomstBlock(doc);
      return;
    }
    ensureStyle(doc);
    installDebug(doc);
    findTables(doc).forEach(function (table) {
      if (table.getAttribute('data-fclm-condense-mode') === 'expanded') {
        applyChartChrome(table);
        return;
      }
      condenseTable(table);
    });
    annotateShifts(doc);
    loadEdits(doc);
  }

  var api = {
    condenseTable: condenseTable,
    restoreTable: restoreTable,
    isWorkRow: isWorkRow,
    findTables: findTables,
    isPurple: isPurple,
    debugReport: debugReport,
    shiftDays: shiftDays,
    annotateShifts: annotateShifts,
    bucketText: bucketText,
    auditsFromRowList: auditsFromRowList,
    paintEdits: paintEdits,
    normalizeStamp: normalizeStamp
  };
  var root = typeof globalThis !== 'undefined' ? globalThis : window;
  root.FCLMCondenseDirectRows = api;

  loadPrefs();

  if (root.FCLM_CONDENSE_NO_BOOT) return;
  if (typeof document === 'undefined') return;

  var busy = false;
  function boot() {
    if (busy) return;
    busy = true;
    try { scan(document); }
    finally { busy = false; }
  }
  boot();
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('load', boot);
  var host = document.body || document.documentElement;
  if (host && typeof MutationObserver === 'function') {
    var timer = 0;
    var observer = new MutationObserver(function () {
      if (busy) return;
      clearTimeout(timer);
      timer = setTimeout(boot, 200);
    });
    observer.observe(host, { childList: true, subtree: true });
  }
})();
