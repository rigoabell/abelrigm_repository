// ==UserScript==
// @name         MEM3 AVA Andon Dashboard
// @namespace    mem3-andon-tracker
// @version      3.8.2
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @description  Tracks AVA andons with CT who/station matching, Odd/Even live board, and master-written Day/Night SharePoint shift logs.
// @author       abelrigm
// @match        https://prod-na.ava.robotics.amazon.dev/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/assignments*
// @match        https://control-tower.meta.amazon.dev/MEM3/*
// @match        https://control-tower.meta.amazon.dev/MEM3/assignments*
// @connect      raw.githubusercontent.com
// @connect      control-tower.meta.amazon.dev
// @connect      beta.control-tower.meta.amazon.dev
// @connect      amazon-my.sharepoint.com
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        unsafeWindow
// @run-at       document-idle
// ==/UserScript==

/*
  Keep Control Tower → MEM3 → Assignments open in another tab (same browser profile).
  Disable the older "MEM3 AVA Andon ↔ Control Tower Matcher".

  Share / install from the raw main URL (same as @updateURL). Installed copies
  poll that file every 5 minutes and prompt when @version on main is newer.

  Legacy paste-in aliases (keep their own @name / @updateURL so old installs update):
    docs/downloads/mem3-ava-andon.user.js
    docs/downloads/mem3-ava-andon-dashboard.user.js
  Identity strings kept for silent checks: MEM3 Andon Tracker / MEM3 AVA Andon /
  MEM3 AVA Andon Dashboard. Version stays above the old 3.7.x line so those clients upgrade.

  AVA mounts into the empty Observer column:
    #root … div:nth-of-type(3) > div.col  (the col that is only &nbsp;)

  Shift activity is saved to OneDrive folder AVA Record (one CSV per shift):
    Day  = 6:00am–5:59pm America/Chicago
    Night = 6:00pm–5:59am America/Chicago

  Only the SharePoint "master" writes those CSVs. Become master with password MEM3
  (takes over the previous master). Everyone else can still view the dashboard.
*/

(function () {
  'use strict';

  const VERSION = '3.8.2';
  const SCRIPT_LABEL = 'MEM3 Andon Tracker';
  // "Last,First" or "Last, First" (optional trailing junk stripped).
  const PERSON_NAME_RE = /^[A-Za-z][A-Za-z'`. -]*,\s*[A-Za-z][A-Za-z'`. -]*$/;
  const PERSON_NAME_FIND = /[A-Za-z][A-Za-z'`. -]*,\s*[A-Za-z][A-Za-z'`. -]*/;
  const KEY_LOGIN = /^(login|alias|username|user|userlogin|employeelogin)$/i;
  const KEY_NAME = /^(name|fullname|full_name|employeename|employee_name|associatename)$/i;
  const CRET_LINES = [1, 2, 3, 4];
  const WAREHOUSE = 'MEM3';
  function pageWindow() {
    return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
  }
  // ~10% taller than 3.4.2 (was min(75vh, 546px)).
  const DASH_H = 'min(83vh, 601px)';
  const SIDE_GAP = '6px';
  const SCROLL_CSS =
    'flex:1;min-height:0;height:100%;max-height:100%;overflow-x:hidden;overflow-y:auto;' +
    '-webkit-overflow-scrolling:touch;overscroll-behavior:contain;scrollbar-gutter:stable';
  function sideCode(line, side) {
    return String(line) + (side === 'Odd' ? 'O' : 'E');
  }
  const SCRIPT_UPDATE_URL =
    'https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-andon-tracker.user.js';
  const SCRIPT_UPDATE_MS = 5 * 60 * 1000;
  const UPDATE_PROMPT_ID = 'mem3-andon-update-prompt';
  let promptedUpdateVer = '';
  const TZ = 'America/Chicago';
  const CT_URL = 'https://beta.control-tower.meta.amazon.dev/MEM3/assignments';
  const SP_SITE = 'https://amazon-my.sharepoint.com/personal/abelrigm_amazon_com';
  const SP_FOLDER = '/personal/abelrigm_amazon_com/Documents/AVA Record';
  const SP_FOLDER_URL =
    'https://amazon-my.sharepoint.com/personal/abelrigm_amazon_com/Documents/AVA%20Record';
  const SHIFT_LOG_KEY = 'shiftActivity';
  const SHIFT_SYNC_KEY = 'shiftSync';
  const SHIFT_SYNC_MS = 60 * 1000;
  // First Observer scrape that no longer shows the andon → cleared.
  const CLEAR_AFTER_MISS = 1;
  const MASTER_PASSWORD = 'MEM3';
  const MASTER_FILE = '_andon_master.json';
  const MASTER_SESSION_KEY = 'andonMasterSession';
  const MASTER_HEARTBEAT_MS = 30 * 1000;
  const MASTER_STALE_MS = 3 * 60 * 1000;
  const isAVA = /ava\.robotics/.test(location.host);
  const now = () => Date.now();
  const strip0 = (x) => String(x).replace(/^0+(?=\d)/, '');
  let spDigest = '';
  let spDigestExp = 0;
  let shiftSyncInFlight = false;
  let lastShiftSyncAt = 0;
  let lastMasterHeartbeatAt = 0;
  let lastMasterPollAt = 0;
  let weAreMaster = false;
  let remoteMaster = null; // { sessionId, alias, heartbeatAt, claimedAt }

  function stationCodes(text) {
    const found = String(text || '').match(/\d+\s*[-–]\s*\d+/g) || [];
    const out = [];
    const seen = Object.create(null);
    for (let i = 0; i < found.length; i++) {
      const m = found[i].match(/(\d+)\s*[-–]\s*(\d+)/);
      if (!m) continue;
      const key = strip0(m[1]) + '-' + strip0(m[2]);
      if (seen[key]) continue;
      seen[key] = true;
      out.push(key);
    }
    return out;
  }

  function avaKey(station) {
    const s = String(station || '').toUpperCase().trim();
    let m = s.match(/^WS-[A-Z0-9]+-[A-Z]+-(\d+)-(\d+)$/);
    if (m) return strip0(m[1]) + '-' + strip0(m[2]);
    m = s.match(/^WS-(\d+)-(\d+)$/);
    if (m) return strip0(m[1]) + '-' + strip0(m[2]);
    const codes = stationCodes(s);
    return codes.length === 1 ? codes[0] : '';
  }

  /** CRET ws-A-CRET-L-SS → line L, Odd/Even from station number. */
  function lineSide(station) {
    const s = String(station || '').toUpperCase().trim();
    let m = s.match(/^WS-[A-Z0-9]+-([A-Z]+)-(\d+)-(\d+)$/);
    let area = '';
    let line = 0;
    let slot = 0;
    if (m) {
      area = m[1];
      line = parseInt(strip0(m[2]), 10) || 0;
      slot = parseInt(strip0(m[3]), 10) || 0;
    } else {
      const key = avaKey(station);
      const parts = key.split('-');
      if (parts.length === 2) {
        line = parseInt(parts[0], 10) || 0;
        slot = parseInt(parts[1], 10) || 0;
      }
    }
    if (!line || !slot) {
      return { area: area || 'Other', line: 0, slot: 0, side: '', label: 'Other' };
    }
    const side = slot % 2 === 1 ? 'Odd' : 'Even';
    const cret = !area || /^CRETS?$/i.test(area);
    return {
      area: area || 'CRET',
      line: line,
      slot: slot,
      side: side,
      cret: cret,
      label: (cret ? 'L' + line : area + ' L' + line) + ' ' + side,
    };
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function tierColor(openMs) {
    if (openMs >= 15 * 6e4) return { bg: '#7a1010', border: '#ff4444', label: '15m+' };
    if (openMs >= 10 * 6e4) return { bg: '#8a4a0a', border: '#ff9900', label: '10m+' };
    if (openMs >= 5 * 6e4) return { bg: '#6b5a10', border: '#e6c200', label: '5m+' };
    return { bg: '#1f4e79', border: '#4a9eda', label: '<5m' };
  }

  function isBlankLogin(login) {
    const s = String(login || '').trim();
    return !s || /^(none|null|n\/a|-|—|unassigned|disabled|override|idle|uph)$/i.test(s);
  }

  function looksLikeLogin(text) {
    // Same rule as Productivity Panel for CT board anchors, plus badge numbers.
    const s = String(text || '').trim();
    if (isBlankLogin(s)) return false;
    if (/uph|idle|override/i.test(s)) return false;
    if (/^[a-z][a-z0-9._-]{2,31}$/i.test(s)) return true;
    if (/^\d{6,12}$/.test(s)) return true;
    return false;
  }

  function isMetricJunk(text) {
    const s = String(text || '');
    return /\bUPH\b|\bIDLE\b|\bOverride\b|\d+(?:\.\d+)?\s*%/i.test(s);
  }

  function extractCanonicalName(text) {
    const raw = String(text || '')
      .replace(/\s*Status\b.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!raw || raw.length > 120 || isMetricJunk(raw) || looksLikeLogin(raw)) return '';
    if (PERSON_NAME_RE.test(raw)) return raw;
    const m = raw.match(PERSON_NAME_FIND);
    if (!m) return '';
    const words = m[0].trim().split(/\s+/);
    while (words.length) {
      const candidate = words.join(' ');
      if (PERSON_NAME_RE.test(candidate)) return candidate;
      words.pop();
    }
    return '';
  }

  function extractPersonName(text) {
    const canonical = extractCanonicalName(text);
    if (canonical) return canonical;
    const raw = String(text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!raw || raw.length > 80 || isMetricJunk(raw) || looksLikeLogin(raw)) return '';
    // Productivity Panel tips use "First Last" (swapped from Last,First).
    if (raw.indexOf(',') === -1 && /^[A-Za-z][A-Za-z'`. -]*(?:\s+[A-Za-z][A-Za-z'`. -]*){1,3}$/.test(raw)) {
      return raw;
    }
    return '';
  }

  function isPersonName(text) {
    return !!extractPersonName(text);
  }

  function cleanStationText(text, login) {
    let station = String(text || '').replace(/\s+/g, ' ').trim();
    if (login) {
      const re = new RegExp('\\b' + String(login).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'ig');
      station = station.replace(re, ' ');
    }
    station = station.replace(/\s+No UPH for\b.*$/i, '');
    station = station.replace(/\s+\d+(?:\.\d+)?\s+UPH\b.*$/i, '');
    station = station.replace(/\s+\d+(?:\.\d+)?%\s+IDLE\b.*$/i, '');
    station = station.replace(/\s+[—–-]\s+IDLE\b.*$/i, '');
    station = station.replace(/\s+IDLE(?:\s+NOW)?\b.*$/i, '');
    station = station.replace(/\s+Override\b.*$/i, '');
    return station.replace(/\s+/g, ' ').replace(/\s*\|\s*$/, '').trim();
  }

  function fmtWhen(t) {
    if (!t) return '';
    return new Date(t).toLocaleString('en-US', {
      timeZone: TZ,
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function fmtOpen(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  }

  // Only keep real associate names (Last, First). Never UPH / IDLE / status.
  function cleanPersonName(n) {
    return extractPersonName(n);
  }

  function pad2(n) {
    return String(n).padStart ? String(n).padStart(2, '0') : (n < 10 ? '0' + n : String(n));
  }

  function chicagoParts(ts) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts || Date.now()));
    const get = function (type) {
      for (let i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
      return '';
    };
    let hour = parseInt(get('hour'), 10);
    if (hour === 24) hour = 0;
    return {
      year: parseInt(get('year'), 10),
      month: parseInt(get('month'), 10),
      day: parseInt(get('day'), 10),
      hour: hour,
      minute: parseInt(get('minute'), 10) || 0,
    };
  }

  function ymdAddDays(y, m, d, delta) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + delta);
    return {
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth() + 1,
      day: dt.getUTCDate(),
    };
  }

  // Day 6:00am–5:59pm · Night 6:00pm–5:59am (America/Chicago). File uses shift-start date.
  function currentShift(ts) {
    const p = chicagoParts(ts);
    const isDay = p.hour >= 6 && p.hour < 18;
    let y = p.year;
    let m = p.month;
    let d = p.day;
    if (!isDay && p.hour < 6) {
      const prev = ymdAddDays(y, m, d, -1);
      y = prev.year;
      m = prev.month;
      d = prev.day;
    }
    const date = y + '-' + pad2(m) + '-' + pad2(d);
    const name = isDay ? 'Day' : 'Night';
    return {
      name: name,
      date: date,
      id: name + '_' + date,
      fileName: name + '_' + date + '.csv',
      label: name + ' ' + date + (isDay ? ' (6:00am–5:59pm)' : ' (6:00pm–5:59am)'),
    };
  }

  function loadShiftStore() {
    const raw = GM_getValue(SHIFT_LOG_KEY, null);
    return raw && typeof raw === 'object' ? raw : {};
  }

  function saveShiftStore(store) {
    GM_setValue(SHIFT_LOG_KEY, store || {});
  }

  function loadShiftSync() {
    const raw = GM_getValue(SHIFT_SYNC_KEY, null);
    return raw && typeof raw === 'object' ? raw : { ok: false, at: 0, error: '', fileName: '', shiftId: '' };
  }

  function saveShiftSync(info) {
    GM_setValue(SHIFT_SYNC_KEY, info || {});
  }

  function ensureShiftBucket(store, shift) {
    if (!store[shift.id]) {
      store[shift.id] = {
        meta: {
          id: shift.id,
          name: shift.name,
          date: shift.date,
          label: shift.label,
          fileName: shift.fileName,
        },
        episodes: {},
      };
    } else {
      store[shift.id].meta = store[shift.id].meta || {};
      store[shift.id].meta.label = shift.label;
      store[shift.id].meta.fileName = shift.fileName;
      if (!store[shift.id].episodes) store[shift.id].episodes = {};
    }
    return store[shift.id];
  }

  function pruneShiftStore(store) {
    const keys = Object.keys(store || {});
    if (keys.length <= 14) return store;
    keys.sort();
    while (keys.length > 14) {
      delete store[keys.shift()];
    }
    return store;
  }

  function trackShiftActivity(enriched) {
    const shift = currentShift();
    const store = pruneShiftStore(loadShiftStore());
    const bucket = ensureShiftBucket(store, shift);
    const active = Object.create(null);
    const openKeyByLogic = Object.create(null);
    const ts = now();
    let closedSomething = false;

    const epKeys = Object.keys(bucket.episodes || {});
    for (let i = 0; i < epKeys.length; i++) {
      const ep = bucket.episodes[epKeys[i]];
      if (ep && ep.status === 'open' && ep.id) openKeyByLogic[ep.id] = epKeys[i];
    }

    for (let i = 0; i < enriched.length; i++) {
      const r = enriched[i];
      const logicId = r.id || r.station + '|' + r.type;
      active[logicId] = true;
      const existingKey = openKeyByLogic[logicId];
      if (existingKey && bucket.episodes[existingKey]) {
        const prev = bucket.episodes[existingKey];
        prev.station = r.station || prev.station || '';
        prev.key = r.key || prev.key || '';
        prev.type = r.type || prev.type || '';
        prev.login = r.login || prev.login || '';
        prev.name = cleanPersonName(r.name) || prev.name || '';
        prev.label = r.label || prev.label || '';
        prev.raisedAt = Math.min(prev.raisedAt || r.raisedAt || ts, r.raisedAt || ts);
        prev.lastSeen = ts;
        prev.miss = 0;
        prev.status = 'open';
        prev.clearedAt = null;
        prev.openMs = 0;
      } else {
        const raisedAt = r.raisedAt || ts;
        const epKey = logicId + '@' + raisedAt;
        bucket.episodes[epKey] = {
          id: logicId,
          station: r.station || '',
          key: r.key || '',
          type: r.type || '',
          login: r.login || '',
          name: cleanPersonName(r.name) || '',
          label: r.label || '',
          raisedAt: raisedAt,
          clearedAt: null,
          lastSeen: ts,
          miss: 0,
          status: 'open',
          openMs: 0,
        };
        openKeyByLogic[logicId] = epKey;
      }
    }

    const keys = Object.keys(bucket.episodes);
    for (let i = 0; i < keys.length; i++) {
      const ep = bucket.episodes[keys[i]];
      if (!ep || ep.status !== 'open') continue;
      if (active[ep.id]) continue;
      ep.miss = (ep.miss || 0) + 1;
      if (ep.miss < CLEAR_AFTER_MISS) continue;
      ep.clearedAt = ts;
      ep.status = 'closed';
      ep.openMs = Math.max(0, ep.clearedAt - (ep.raisedAt || ep.clearedAt));
      closedSomething = true;
    }

    saveShiftStore(store);
    if (closedSomething) {
      lastShiftSyncAt = 0;
      setTimeout(function () {
        syncShiftToSharePoint(true);
      }, 300);
    }
    return shift;
  }

  function shiftEpisodeStats(bucket) {
    const eps = (bucket && bucket.episodes) || {};
    const keys = Object.keys(eps);
    let open = 0;
    let closed = 0;
    const sampleClosed = [];
    for (let i = 0; i < keys.length; i++) {
      const ep = eps[keys[i]];
      if (!ep) continue;
      if (ep.status === 'closed') {
        closed++;
        if (sampleClosed.length < 8) {
          sampleClosed.push({
            station: ep.station,
            type: ep.type,
            login: ep.login || null,
            raisedAt: fmtWhen(ep.raisedAt),
            clearedAt: fmtWhen(ep.clearedAt),
            durationMin: ((ep.openMs || 0) / 60000).toFixed(1),
          });
        }
      } else open++;
    }
    return { open: open, closed: closed, total: keys.length, sampleClosed: sampleClosed };
  }

  function csvEscape(v) {
    const s = String(v == null ? '' : v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function shiftCsv(bucket) {
    const header = [
      'shift',
      'status',
      'raised_at',
      'cleared_at',
      'duration_min',
      'station',
      'station_key',
      'line_side',
      'type',
      'login',
      'name',
    ];
    const lines = [header.join(',')];
    const eps = bucket.episodes || {};
    const ids = Object.keys(eps).sort(function (a, b) {
      return (eps[a].raisedAt || 0) - (eps[b].raisedAt || 0);
    });
    for (let i = 0; i < ids.length; i++) {
      const ep = eps[ids[i]];
      const openMs =
        ep.status === 'closed'
          ? ep.openMs || Math.max(0, (ep.clearedAt || 0) - (ep.raisedAt || 0))
          : Math.max(0, now() - (ep.raisedAt || now()));
      lines.push(
        [
          csvEscape((bucket.meta && bucket.meta.label) || ''),
          csvEscape(ep.status || ''),
          csvEscape(fmtWhen(ep.raisedAt)),
          csvEscape(ep.clearedAt ? fmtWhen(ep.clearedAt) : ''),
          csvEscape((openMs / 60000).toFixed(1)),
          csvEscape(ep.station || ''),
          csvEscape(ep.key || ''),
          csvEscape(ep.label || ''),
          csvEscape(ep.type || ''),
          csvEscape(ep.login || ''),
          csvEscape(ep.name || ''),
        ].join(',')
      );
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function quoteSpPath(path) {
    return String(path || '').replace(/'/g, "''");
  }

  function gmReq(url, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: opts.method || 'GET',
        url: url,
        headers: opts.headers || {},
        data: opts.body,
        anonymous: false,
        onload: function (res) {
          resolve(res);
        },
        onerror: function () {
          reject(new Error('Network error talking to SharePoint.'));
        },
        ontimeout: function () {
          reject(new Error('SharePoint timed out.'));
        },
      });
    });
  }

  function spJson(url, opts) {
    opts = opts || {};
    const headers = Object.assign({ Accept: 'application/json;odata=nometadata' }, opts.headers || {});
    return gmReq(url, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body,
    }).then(function (res) {
      let json = null;
      try {
        json = res.responseText ? JSON.parse(res.responseText) : null;
      } catch (e) {
        json = null;
      }
      if (res.status < 200 || res.status >= 300) {
        const msg =
          (json && json.error && (json.error.message || (json.error.message && json.error.message.value))) ||
          (json && json['odata.error'] && json['odata.error'].message && json['odata.error'].message.value) ||
          res.statusText ||
          String(res.status);
        throw new Error(res.status + ' ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)));
      }
      return json;
    });
  }

  function spGetDigest() {
    if (spDigest && Date.now() < spDigestExp) return Promise.resolve(spDigest);
    return spJson(SP_SITE + '/_api/contextinfo', { method: 'POST' }).then(function (json) {
      spDigest =
        (json && json.FormDigestValue) ||
        (json && json.GetContextWebInformation && json.GetContextWebInformation.FormDigestValue) ||
        '';
      spDigestExp = Date.now() + 18 * 60 * 1000;
      if (!spDigest) throw new Error('No SharePoint form digest');
      return spDigest;
    });
  }

  function spEnsureFolder() {
    return gmReq(SP_SITE + '/_api/web/GetFolderByServerRelativeUrl(@p)?@p=\'' + quoteSpPath(SP_FOLDER) + '\'', {
      headers: { Accept: 'application/json;odata=nometadata' },
    }).then(function (res) {
      if (res.status >= 200 && res.status < 300) return;
      return spGetDigest().then(function (d) {
        return gmReq(SP_SITE + '/_api/web/folders', {
          method: 'POST',
          headers: {
            Accept: 'application/json;odata=nometadata',
            'Content-Type': 'application/json;odata=nometadata',
            'X-RequestDigest': d,
          },
          body: JSON.stringify({ ServerRelativeUrl: SP_FOLDER }),
        }).then(function (created) {
          if (created.status === 409) return;
          if (created.status < 200 || created.status >= 300) {
            throw new Error(created.status + ' create folder ' + (created.responseText || '').slice(0, 160));
          }
        });
      });
    });
  }

  function spWriteTextFile(fileName, text, contentType) {
    return spEnsureFolder()
      .then(function () {
        return spGetDigest();
      })
      .then(function (d) {
        const url =
          SP_SITE +
          '/_api/web/GetFolderByServerRelativeUrl(@p)/Files/add(url=\'' +
          String(fileName).replace(/'/g, '') +
          '\',overwrite=true)?@p=\'' +
          quoteSpPath(SP_FOLDER) +
          '\'';
        return gmReq(url, {
          method: 'POST',
          headers: {
            Accept: 'application/json;odata=nometadata',
            'Content-Type': contentType || 'text/plain; charset=utf-8',
            'X-RequestDigest': d,
          },
          body: text,
        });
      })
      .then(function (res) {
        if (res.status < 200 || res.status >= 300) {
          throw new Error(res.status + ' ' + String(res.responseText || res.statusText || '').slice(0, 180));
        }
        return true;
      });
  }

  function spWriteShiftCsv(fileName, csvText) {
    return spWriteTextFile(fileName, csvText, 'text/csv; charset=utf-8');
  }

  function spReadTextFile(fileName) {
    const path = SP_FOLDER + '/' + fileName;
    return gmReq(
      SP_SITE + '/_api/web/GetFileByServerRelativeUrl(@p)/$value?@p=\'' + quoteSpPath(path) + '\'',
      { headers: { Accept: 'text/plain' } }
    ).then(function (res) {
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(res.status + ' ' + String(res.responseText || res.statusText || '').slice(0, 160));
      }
      return res.responseText == null ? '' : String(res.responseText);
    });
  }

  function newMasterSessionId() {
    return (
      'm' +
      now().toString(36) +
      '-' +
      Math.random().toString(36).slice(2, 10) +
      Math.random().toString(36).slice(2, 6)
    );
  }

  function aliasFromSpLogin(login) {
    const s = String(login || '');
    const mail = s.match(/([a-z0-9._-]+)@/i);
    if (mail) return mail[1].toLowerCase();
    const tail = s.split('|').pop() || s;
    return tail.replace(/[^a-z0-9._-]/gi, '').slice(0, 32) || 'operator';
  }

  function loadMasterSession() {
    const raw = GM_getValue(MASTER_SESSION_KEY, null);
    return raw && typeof raw === 'object' && raw.sessionId ? raw : null;
  }

  function saveMasterSession(session) {
    GM_setValue(MASTER_SESSION_KEY, session || null);
  }

  function clearMasterSession() {
    weAreMaster = false;
    saveMasterSession(null);
  }

  function parseMasterPayload(text) {
    if (!text) return null;
    try {
      const j = JSON.parse(text);
      if (!j || !j.sessionId) return null;
      return {
        sessionId: String(j.sessionId),
        alias: String(j.alias || 'unknown'),
        claimedAt: Number(j.claimedAt) || 0,
        heartbeatAt: Number(j.heartbeatAt) || Number(j.claimedAt) || 0,
        version: String(j.version || ''),
      };
    } catch (e) {
      return null;
    }
  }

  function fetchRemoteMaster() {
    return spReadTextFile(MASTER_FILE)
      .then(function (text) {
        remoteMaster = parseMasterPayload(text);
        return remoteMaster;
      })
      .catch(function () {
        // Missing file or read error — treat as no master.
        remoteMaster = null;
        return null;
      });
  }

  function writeMasterLock(session) {
    const payload = {
      sessionId: session.sessionId,
      alias: session.alias,
      claimedAt: session.claimedAt || now(),
      heartbeatAt: now(),
      version: VERSION,
    };
    return spWriteTextFile(MASTER_FILE, JSON.stringify(payload, null, 2), 'application/json; charset=utf-8').then(
      function () {
        return payload;
      }
    );
  }

  function resolveSpAlias() {
    return spJson(
      SP_SITE + '/_api/web/currentuser?$select=Title,LoginName,Email,UserPrincipalName'
    )
      .then(function (user) {
        return aliasFromSpLogin(
          (user && (user.UserPrincipalName || user.Email || user.LoginName)) || ''
        );
      })
      .catch(function () {
        return 'operator';
      });
  }

  function applyMasterState(remote) {
    remoteMaster = remote || null;
    const local = loadMasterSession();
    if (local && remote && remote.sessionId === local.sessionId) {
      weAreMaster = true;
      return true;
    }
    if (local && (!remote || remote.sessionId !== local.sessionId)) {
      // Someone else took over (or lock gone) — demote quietly.
      clearMasterSession();
    }
    weAreMaster = false;
    return false;
  }

  function refreshMasterStatus(force) {
    if (!isAVA) return Promise.resolve(false);
    if (!force && lastMasterPollAt && now() - lastMasterPollAt < 8 * 1000) {
      return Promise.resolve(weAreMaster);
    }
    lastMasterPollAt = now();
    return fetchRemoteMaster()
      .then(function (remote) {
        const still = applyMasterState(remote);
        if (!still) return false;
        // Heartbeat so viewers see a live master and takeovers stay honest.
        if (!lastMasterHeartbeatAt || now() - lastMasterHeartbeatAt >= MASTER_HEARTBEAT_MS) {
          lastMasterHeartbeatAt = now();
          const local = loadMasterSession();
          if (!local) return false;
          return writeMasterLock(local)
            .then(function () {
              return fetchRemoteMaster();
            })
            .then(function (again) {
              return applyMasterState(again);
            })
            .catch(function () {
              return still;
            });
        }
        return still;
      })
      .catch(function () {
        return weAreMaster;
      });
  }

  function becomeMaster() {
    let typed;
    try {
      typed = window.prompt('Enter master password to write AVA Record for this shift:', '');
    } catch (e) {
      return Promise.resolve({
        ok: false,
        error: 'Browser blocked the password prompt. Allow prompts for this site, or try again.',
      });
    }
    if (typed == null) return Promise.resolve({ ok: false, cancelled: true });
    if (String(typed) !== MASTER_PASSWORD) {
      window.alert('Wrong password.');
      return Promise.resolve({ ok: false, error: 'bad password' });
    }
    return resolveSpAlias()
      .then(function (alias) {
        const session = {
          sessionId: newMasterSessionId(),
          alias: alias,
          claimedAt: now(),
        };
        saveMasterSession(session);
        return writeMasterLock(session)
          .then(function () {
            // Re-read to win races: only the last writer keeps master.
            return fetchRemoteMaster();
          })
          .then(function (remote) {
            if (!remote || remote.sessionId !== session.sessionId) {
              clearMasterSession();
              return {
                ok: false,
                error: 'Lost master race to ' + ((remote && remote.alias) || 'another user'),
              };
            }
            applyMasterState(remote);
            lastMasterHeartbeatAt = now();
            lastShiftSyncAt = 0;
            return syncShiftToSharePoint(true).then(function (info) {
              return {
                ok: true,
                alias: session.alias,
                sync: info,
              };
            });
          });
      })
      .catch(function (err) {
        clearMasterSession();
        const msg = err && err.message ? String(err.message) : String(err || 'SharePoint write failed');
        const denied = /\b403\b|\b401\b|access denied|forbidden/i.test(msg);
        return {
          ok: false,
          error: denied
            ? 'SharePoint blocked the write (no access to AVA Record). Ask abelrigm to share that folder with edit rights.'
            : 'Could not become master: ' + msg.slice(0, 180),
        };
      });
  }

  function masterStatusLabel() {
    if (weAreMaster) {
      const local = loadMasterSession();
      return 'Master: you' + (local && local.alias ? ' (' + local.alias + ')' : '');
    }
    if (remoteMaster && remoteMaster.alias) {
      const age = remoteMaster.heartbeatAt ? now() - remoteMaster.heartbeatAt : 0;
      const stale = age > MASTER_STALE_MS ? ' · stale' : '';
      return 'Master: ' + remoteMaster.alias + stale;
    }
    return 'Viewer · no master';
  }

  function syncShiftToSharePoint(force) {
    if (!isAVA) return Promise.resolve(null);
    if (!weAreMaster) {
      return Promise.resolve({
        ok: false,
        skipped: true,
        error: 'Not master — become master to write SharePoint',
        at: now(),
        fileName: currentShift().fileName,
        shiftId: currentShift().id,
        count: 0,
      });
    }
    if (shiftSyncInFlight) return Promise.resolve(null);
    if (!force && lastShiftSyncAt && now() - lastShiftSyncAt < SHIFT_SYNC_MS) return Promise.resolve(null);
    const shift = currentShift();
    const store = loadShiftStore();
    const bucket = ensureShiftBucket(store, shift);
    const count = Object.keys(bucket.episodes || {}).length;
    if (!count && !force) return Promise.resolve(null);
    shiftSyncInFlight = true;
    // Confirm we still own the lock before overwriting the shift CSV.
    return fetchRemoteMaster()
      .then(function (remote) {
        if (!applyMasterState(remote)) {
          throw new Error('No longer master — another writer took over');
        }
        const csv = shiftCsv(bucket);
        return spWriteShiftCsv(shift.fileName, csv);
      })
      .then(function () {
        lastShiftSyncAt = now();
        const info = {
          ok: true,
          at: lastShiftSyncAt,
          error: '',
          fileName: shift.fileName,
          shiftId: shift.id,
          count: count,
          master: true,
        };
        saveShiftSync(info);
        shiftSyncInFlight = false;
        return info;
      })
      .catch(function (err) {
        lastShiftSyncAt = now();
        const info = {
          ok: false,
          at: lastShiftSyncAt,
          error: String((err && err.message) || err || 'SharePoint save failed').slice(0, 220),
          fileName: shift.fileName,
          shiftId: shift.id,
          count: count,
          master: weAreMaster,
        };
        saveShiftSync(info);
        shiftSyncInFlight = false;
        return info;
      });
  }

  function shiftSyncLabel() {
    const sync = loadShiftSync();
    const shift = currentShift();
    if (!weAreMaster) return shift.name + ' · view';
    if (!sync.at) return shift.name + ' · SP…';
    if (sync.ok) return shift.name + ' · SP ✓';
    return shift.name + ' · SP !';
  }

  function scrubRosterMaps(byCode, byLogin) {
    const names = Object.create(null);
    const srcNames = byLogin || {};
    const nameKeys = Object.keys(srcNames);
    for (let i = 0; i < nameKeys.length; i++) {
      const n = cleanPersonName(srcNames[nameKeys[i]]);
      if (n) names[String(nameKeys[i]).toLowerCase()] = n;
    }
    const codes = Object.keys(byCode || {});
    const out = Object.create(null);
    for (let i = 0; i < codes.length; i++) {
      const p = byCode[codes[i]];
      if (!p || isBlankLogin(p.login)) continue;
      const login = String(p.login).trim();
      const key = login.toLowerCase();
      const name = cleanPersonName(p.name) || names[key] || '';
      if (name) names[key] = name;
      out[codes[i]] = {
        login: login,
        name: name,
        station: cleanStationText(p.station || '', login),
      };
    }
    return { byCode: out, byLogin: names };
  }

  function loadRoster() {
    const raw = GM_getValue('roster', null);
    if (!raw || typeof raw !== 'object') return { ts: 0, byCode: {}, byLogin: {}, stations: 0 };
    if (raw.byCode) {
      const scrubbed = scrubRosterMaps(raw.byCode || {}, raw.byLogin || {});
      return {
        ts: raw.ts || 0,
        byCode: scrubbed.byCode,
        byLogin: scrubbed.byLogin,
        stations: Object.keys(scrubbed.byCode).length,
      };
    }
    // Migrate Matcher shape
    const byCode = Object.create(null);
    const byLogin = Object.create(null);
    const data = raw.data || {};
    const keys = Object.keys(data);
    for (let i = 0; i < keys.length; i++) {
      const rec = data[keys[i]];
      if (!rec || isBlankLogin(rec.login)) continue;
      const login = String(rec.login).trim();
      const name = cleanPersonName(rec.name);
      if (name) byLogin[login.toLowerCase()] = name;
      const codes = stationCodes(rec.station || '');
      for (let c = 0; c < codes.length; c++) {
        byCode[codes[c]] = {
          login: login,
          name: name,
          station: cleanStationText(rec.station || '', login),
        };
      }
    }
    const scrubbed = scrubRosterMaps(byCode, byLogin);
    return { ts: raw.ts || 0, byCode: scrubbed.byCode, byLogin: scrubbed.byLogin, stations: Object.keys(scrubbed.byCode).length };
  }

  function saveRoster(byCode, byLogin) {
    const scrubbed = scrubRosterMaps(byCode || {}, byLogin || {});
    GM_setValue('roster', {
      ts: now(),
      byCode: scrubbed.byCode,
      byLogin: scrubbed.byLogin,
      stations: Object.keys(scrubbed.byCode).length,
    });
  }

  function lookup(station, roster) {
    const R = roster || loadRoster();
    const key = avaKey(station);
    if (key && R.byCode && R.byCode[key]) {
      const hit = R.byCode[key];
      const name =
        cleanPersonName(hit.name) ||
        (hit.login && R.byLogin && R.byLogin[String(hit.login).toLowerCase()]) ||
        '';
      return {
        key: key,
        login: hit.login || '',
        name: name,
        station: hit.station || '',
      };
    }
    return { key: key || '', login: '', name: '', station: '' };
  }

  function copyText(text) {
    return new Promise(function (resolve, reject) {
      if (typeof GM_setClipboard === 'function') {
        try {
          GM_setClipboard(text, { type: 'text' });
          resolve();
          return;
        } catch (e) { /* fall through */ }
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(resolve).catch(reject);
        return;
      }
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        if (document.execCommand('copy')) resolve();
        else reject(new Error('copy failed'));
      } catch (e) {
        reject(e);
      } finally {
        ta.remove();
      }
    });
  }

  /* ===== Silent update check (same idea as Productivity Panel) ===== */
  function scriptVersionNewer(remote, local) {
    const parts = function (v) {
      return String(v || '')
        .trim()
        .split(/[^\d]+/)
        .map(function (n) {
          return parseInt(n, 10) || 0;
        });
    };
    const a = parts(remote);
    const b = parts(local);
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const x = a[i] || 0;
      const y = b[i] || 0;
      if (x > y) return true;
      if (x < y) return false;
    }
    return false;
  }

  function openScriptInstall() {
    if (typeof GM_openInTab === 'function') {
      GM_openInTab(SCRIPT_UPDATE_URL, { active: true });
      return;
    }
    window.open(SCRIPT_UPDATE_URL, '_blank');
  }

  function updateStep(text, highlight) {
    const item = document.createElement('li');
    item.textContent = text;
    item.style.cssText =
      'margin:0 0 10px 0; line-height:1.4;' +
      (highlight
        ? 'background:#3d2e00; border:2px solid #d29922; border-radius:8px; padding:10px 12px; font-weight:800; font-size:16px;'
        : 'font-weight:650;');
    return item;
  }

  function showUpdatePrompt(remote) {
    if (!document.body) {
      setTimeout(function () {
        showUpdatePrompt(remote);
      }, 500);
      return;
    }
    let overlay = document.getElementById(UPDATE_PROMPT_ID);
    if (overlay) {
      const verEl = overlay.querySelector('[data-ver]');
      if (verEl) verEl.textContent = remote;
      return;
    }
    overlay = document.createElement('div');
    overlay.id = UPDATE_PROMPT_ID;
    overlay.style.cssText =
      'position:fixed; inset:0; z-index:2147483646; background:rgba(0,0,0,0.55); ' +
      'display:flex; align-items:center; justify-content:center; ' +
      'font-family:Segoe UI,system-ui,sans-serif; color:#ffffff;';
    const card = document.createElement('div');
    card.style.cssText =
      'width:min(560px, calc(100% - 24px)); background:#161b22; ' +
      'border:1px solid #8b949e; border-radius:12px; padding:18px;';
    const title = document.createElement('div');
    title.textContent = 'Stop. Do these steps in order.';
    title.style.cssText = 'font-size:20px; font-weight:800;';
    const note = document.createElement('div');
    note.style.cssText = 'font-size:15px; font-weight:650; color:#ffffff; margin-top:8px;';
    note.appendChild(document.createTextNode(SCRIPT_LABEL + ': you have version ' + VERSION + '. Version '));
    const verEl = document.createElement('span');
    verEl.setAttribute('data-ver', remote);
    verEl.textContent = remote;
    note.appendChild(verEl);
    note.appendChild(document.createTextNode(' is ready. Do not skip the refresh.'));
    const steps = document.createElement('ol');
    steps.style.cssText = 'margin:14px 0 0; padding-left:22px; font-size:15px; color:#ffffff;';
    steps.appendChild(updateStep('A new tab just opened. Click that tab.'));
    steps.appendChild(
      updateStep('On that tab, click Install. The button might say Update or Reinstall. Click it.')
    );
    steps.appendChild(updateStep('Come back to this tab. This is the screen you are looking at right now.'));
    steps.appendChild(
      updateStep('Refresh this screen. Click the round arrow at the top of the browser. Or press the F5 key.', true)
    );
    steps.appendChild(updateStep('Wait until the page finishes loading. Then you are done.'));
    const warn = document.createElement('div');
    warn.textContent = 'If you do not refresh this screen, nothing changed. You are still on the old script.';
    warn.style.cssText = 'margin-top:4px; font-size:15px; font-weight:800; color:#d29922;';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; justify-content:flex-end; gap:8px; margin-top:16px;';
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = 'Not now';
    later.style.cssText =
      'padding:8px 12px; border-radius:8px; cursor:pointer; color:#ffffff; ' +
      'background:#0d1117; border:1px solid #8b949e; font:800 13px Segoe UI,system-ui,sans-serif;';
    later.addEventListener('click', function () {
      overlay.remove();
    });
    const go = document.createElement('button');
    go.type = 'button';
    go.textContent = 'Open the update tab again';
    go.style.cssText =
      'padding:8px 12px; border-radius:8px; cursor:pointer; color:#ffffff; ' +
      'background:#0d1117; border:1px solid #58a6ff; font:800 13px Segoe UI,system-ui,sans-serif;';
    go.addEventListener('click', function () {
      openScriptInstall();
    });
    row.appendChild(later);
    row.appendChild(go);
    card.appendChild(title);
    card.appendChild(note);
    card.appendChild(steps);
    card.appendChild(warn);
    card.appendChild(row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    openScriptInstall();
  }

  function pullScriptUpdate() {
    if (typeof GM_xmlhttpRequest !== 'function') return;
    GM_xmlhttpRequest({
      method: 'GET',
      url: SCRIPT_UPDATE_URL + '?t=' + Date.now(),
      timeout: 20000,
      anonymous: false,
      onload: function (r) {
        const src = r.responseText || '';
        if (r.status < 200 || r.status >= 400) return;
        if (src.indexOf('==UserScript==') === -1) return;
        if (
          src.indexOf('MEM3 Andon Tracker') === -1 &&
          src.indexOf('MEM3 AVA Andon Dashboard') === -1 &&
          src.indexOf('MEM3 AVA Andon') === -1
        ) {
          return;
        }
        const m = /@version\s+(\S+)/.exec(src);
        if (!m) return;
        const remote = m[1];
        if (remote === VERSION || !scriptVersionNewer(remote, VERSION)) return;
        if (promptedUpdateVer === remote && document.getElementById(UPDATE_PROMPT_ID)) return;
        promptedUpdateVer = remote;
        showUpdatePrompt(remote);
      },
    });
  }

  function startSilentUpdates() {
    pullScriptUpdate();
    setInterval(pullScriptUpdate, SCRIPT_UPDATE_MS);
  }

  /* ========== CONTROL TOWER: build station → AA map ========== */
  if (!isAVA) {
    let lastScrape = {
      anchors: 0,
      withStation: 0,
      codes: 0,
      sampleRows: [],
      path: location.pathname,
    };

    const byLoginNames = Object.create(null);

    function rememberName(login, name) {
      const n = cleanPersonName(name);
      if (isBlankLogin(login) || !n) return;
      byLoginNames[String(login).toLowerCase()] = n;
    }

    function addCodes(byCode, login, name, stationText) {
      if (isBlankLogin(login) || !looksLikeLogin(login)) return 0;
      const station = cleanStationText(stationText, login).slice(0, 200);
      const codes = stationCodes(station);
      if (!codes.length) return 0;
      rememberName(login, name);
      const resolved =
        cleanPersonName(name) || byLoginNames[String(login).toLowerCase()] || '';
      const person = {
        login: String(login).trim(),
        name: resolved,
        station: station,
      };
      for (let i = 0; i < codes.length; i++) byCode[codes[i]] = person;
      return codes.length;
    }

    function stationFromRow(anchor, login) {
      const tr = anchor && anchor.closest ? anchor.closest('tr') : null;
      let station = tr ? String(tr.innerText || tr.textContent || '') : '';
      station = station.replace(/\s+/g, ' ').trim();
      return cleanStationText(station, login);
    }

    function nameFromReact(el) {
      if (!el) return '';
      let keys = [];
      try {
        keys = Object.keys(el);
      } catch (e) {
        return '';
      }
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        if (key.indexOf('__reactFiber') !== 0 && key.indexOf('__reactInternalInstance') !== 0) continue;
        let node = el[key];
        let hops = 0;
        while (node && hops < 12) {
          const props = node.memoizedProps || node.pendingProps;
          if (props && typeof props === 'object') {
            const tryKeys = ['name', 'fullName', 'employeeName', 'associateName', 'displayName', 'title', 'aria-label', 'alt'];
            for (let k = 0; k < tryKeys.length; k++) {
              const n = cleanPersonName(props[tryKeys[k]]);
              if (n) return n;
            }
            if (props.children && typeof props.children === 'string') {
              const n = cleanPersonName(props.children);
              if (n) return n;
            }
          }
          node = node.return;
          hops++;
        }
      }
      return '';
    }

    function nameFromRow(anchor, login) {
      const key = String(login || '').toLowerCase();
      const cached = byLoginNames[key];
      if (cached) return cached;
      // Productivity Panel writes First Last onto login anchors when IDENTITY is loaded.
      if (anchor && anchor.getAttribute) {
        const tip = cleanPersonName(anchor.getAttribute('data-mem3-name-tip') || '');
        if (tip) {
          rememberName(login, tip);
          return tip;
        }
      }
      const tr = anchor && anchor.closest ? anchor.closest('tr') : null;
      if (!tr) return '';
      const fromReact = nameFromReact(anchor) || nameFromReact(tr);
      if (fromReact) {
        rememberName(login, fromReact);
        return fromReact;
      }
      const img = tr.querySelector('img[alt]');
      if (img) {
        const alt = cleanPersonName(img.getAttribute('alt') || '');
        if (alt) {
          rememberName(login, alt);
          return alt;
        }
      }
      const titled = cleanPersonName(anchor.getAttribute('title') || anchor.getAttribute('aria-label') || '');
      if (titled) {
        rememberName(login, titled);
        return titled;
      }
      const text = (tr.innerText || '').replace(/\s+/g, ' ').trim();
      const extracted = extractPersonName(text);
      if (extracted) {
        rememberName(login, extracted);
        return extracted;
      }
      return '';
    }

    function scrapeProductivityTips() {
      const tips = document.querySelectorAll('[data-mem3-name-tip]');
      for (let i = 0; i < tips.length; i++) {
        const el = tips[i];
        const tip = cleanPersonName(el.getAttribute('data-mem3-name-tip') || '');
        if (!tip) continue;
        const login = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (looksLikeLogin(login)) rememberName(login, tip);
      }
    }

    function boardAnchors() {
      const out = [];
      const seen = Object.create(null);
      const tables = document.querySelectorAll('table');
      for (let t = 0; t < tables.length; t++) {
        const anchors = tables[t].querySelectorAll(
          'tbody a[role="button"], tbody a[mdn-link], tbody a'
        );
        for (let a = 0; a < anchors.length; a++) {
          const anchor = anchors[a];
          const login = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
          if (!looksLikeLogin(login)) continue;
          if (seen[login.toLowerCase() + '|' + (anchor.closest('tr') && anchor.closest('tr').rowIndex)]) continue;
          seen[login.toLowerCase() + '|' + (anchor.closest('tr') ? anchor.closest('tr').rowIndex : a)] = true;
          out.push(anchor);
        }
      }
      // Fallback if CT markup is not table-based
      if (!out.length) {
        const all = document.querySelectorAll('a[role="button"], a[mdn-link], a');
        for (let i = 0; i < all.length; i++) {
          const login = (all[i].textContent || '').replace(/\s+/g, ' ').trim();
          if (!looksLikeLogin(login)) continue;
          out.push(all[i]);
        }
      }
      return out;
    }

    function scrapeRoster() {
      const byCode = Object.create(null);
      const anchors = boardAnchors();
      const sampleRows = [];
      let withStation = 0;
      let withName = 0;

      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const login = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
        const station = stationFromRow(anchor, login);
        const name = nameFromRow(anchor, login);
        const added = addCodes(byCode, login, name, station);
        if (added) withStation++;
        if (name || byLoginNames[login.toLowerCase()]) withName++;
        if (sampleRows.length < 12) {
          sampleRows.push({
            login: login,
            name: name || byLoginNames[login.toLowerCase()] || '',
            station: station.slice(0, 120),
            codes: stationCodes(station),
            hasTr: !!(anchor.closest && anchor.closest('tr')),
          });
        }
      }

      lastScrape = {
        anchors: anchors.length,
        withStation: withStation,
        withName: withName,
        codes: Object.keys(byCode).length,
        namedLogins: Object.keys(byLoginNames).length,
        sampleRows: sampleRows,
        path: location.pathname,
        tables: document.querySelectorAll('table').length,
      };
      return byCode;
    }

    const identityDebug = {
      lastOk: false,
      lastStatus: '',
      lastBytes: 0,
      harvested: 0,
      sample: [],
    };

    // Harvest login → Last, First from CT employee roster JSON (strict comma names).
    function harvestIdentities(data) {
      let budget = 1000000;
      let found = 0;
      const stack = [data];
      const samples = [];
      while (stack.length && budget > 0) {
        const node = stack.pop();
        budget--;
        if (!node || typeof node !== 'object') continue;
        if (Array.isArray(node)) {
          for (let i = 0; i < node.length; i++) stack.push(node[i]);
          continue;
        }
        let keys;
        try {
          keys = Object.keys(node);
        } catch (e) {
          continue;
        }
        let login = '';
        let name = '';
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          const v = node[k];
          if (v && typeof v === 'object') {
            stack.push(v);
            continue;
          }
          if (v == null) continue;
          const s = String(v).trim();
          if (!s || s.length > 120) continue;
          if (KEY_LOGIN.test(k) && looksLikeLogin(s)) login = s;
          else if (KEY_NAME.test(k)) {
            const n = extractCanonicalName(s);
            if (n) name = n;
          }
        }
        if (login && name) {
          rememberName(login, name);
          found++;
          if (samples.length < 8) samples.push(login + ' → ' + name);
        }
      }
      if (found) {
        identityDebug.harvested = Object.keys(byLoginNames).length;
        identityDebug.sample = samples;
        identityDebug.lastOk = true;
      }
      return found;
    }

    function applyNamesToBoard(byCode) {
      const codes = Object.keys(byCode);
      for (let i = 0; i < codes.length; i++) {
        const p = byCode[codes[i]];
        if (!p || !p.login) continue;
        const n = cleanPersonName(p.name) || byLoginNames[String(p.login).toLowerCase()] || '';
        if (n) p.name = n;
        p.station = cleanStationText(p.station || '', p.login);
      }
      return byCode;
    }

    function mergePayload(body, meta) {
      try {
        let text = body;
        if (typeof text !== 'string') {
          if (text && typeof text === 'object') text = JSON.stringify(text);
          else return;
        }
        if (text.length > 4e6 || !/^\s*[\[{]/.test(text)) {
          if (meta) {
            identityDebug.lastStatus = (meta || '') + ' not-json';
            identityDebug.lastBytes = text.length;
          }
          return;
        }
        const j = JSON.parse(text);
        const before = Object.keys(byLoginNames).length;
        harvestIdentities(j);
        const after = Object.keys(byLoginNames).length;
        if (meta) {
          identityDebug.lastStatus = meta + (after > before ? ' +' + (after - before) + ' names' : ' 0 new');
          identityDebug.lastBytes = text.length;
          identityDebug.lastOk = after > 0;
          identityDebug.harvested = after;
        }
        const byCode = applyNamesToBoard(scrapeRoster());
        if (Object.keys(byCode).length || after) saveRoster(byCode, byLoginNames);
      } catch (e) {
        if (meta) identityDebug.lastStatus = meta + ' parse-error';
      }
    }

    function installNetHook() {
      const win = pageWindow();
      try {
        const of = win.fetch;
        if (of && !of.__mem3Andon) {
          const patched = function () {
            const a = arguments;
            const url = typeof a[0] === 'string' ? a[0] : (a[0] && a[0].url) || '';
            return of.apply(this, a).then(function (r) {
              try {
                r.clone()
                  .text()
                  .then(function (t) {
                    mergePayload(t, /get_employee_roster|read_assignments/i.test(String(url)) ? 'hook-roster' : 'hook');
                  })
                  .catch(function () {});
              } catch (e) { /* ignore */ }
              return r;
            });
          };
          patched.__mem3Andon = true;
          win.fetch = patched;
        }
      } catch (e) { /* ignore */ }
      try {
        const proto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
        if (proto && !proto.__mem3Andon) {
          const oo = proto.open;
          proto.open = function (m, u) {
            this.__mem3Url = u;
            return oo.apply(this, arguments);
          };
          const os = proto.send;
          proto.send = function () {
            this.addEventListener('load', function () {
              try {
                if (!this.responseType || this.responseType === 'text' || this.responseType === '' || this.responseType === 'json') {
                  const payload =
                    this.responseType === 'json' ? this.response : this.responseText;
                  mergePayload(payload, /get_employee_roster|read_assignments/i.test(String(this.__mem3Url || '')) ? 'xhr-roster' : 'xhr');
                }
              } catch (e) { /* ignore */ }
            });
            return os.apply(this, arguments);
          };
          proto.__mem3Andon = true;
        }
      } catch (e) { /* ignore */ }
    }

    function loadEmployeeRoster() {
      const win = pageWindow();
      const url = '/api/v1/get_employee_roster';
      const body = JSON.stringify({ whid: WAREHOUSE });
      identityDebug.lastStatus = 'fetching…';
      const done = function (text, label) {
        mergePayload(text, label || 'roster-post');
        scrapeProductivityTips();
      };
      try {
        win
          .fetch(url, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: body,
          })
          .then(function (r) {
            identityDebug.lastStatus = 'roster HTTP ' + r.status;
            return r.text();
          })
          .then(function (text) {
            done(text, 'roster-post');
          })
          .catch(function (err) {
            identityDebug.lastStatus = 'roster fetch fail';
            // Fallback: GM_xhr (may still work with cookies on some browsers)
            try {
              GM_xmlhttpRequest({
                method: 'POST',
                url: location.origin + url,
                headers: { 'Content-Type': 'application/json' },
                data: body,
                onload: function (res) {
                  identityDebug.lastStatus = 'gm-roster HTTP ' + res.status;
                  done(res.responseText || '', 'gm-roster');
                },
                onerror: function () {
                  identityDebug.lastStatus = 'gm-roster fail';
                },
              });
            } catch (e2) {
              identityDebug.lastStatus = 'roster unavailable';
            }
          });
      } catch (e) {
        identityDebug.lastStatus = 'roster threw';
      }
    }

    function buildCtDebugPayload() {
      const cur = loadRoster();
      const onAssignments = /assignments/i.test(location.pathname);
      const sample = Object.keys(cur.byCode || {})
        .slice(0, 30)
        .map(function (k) {
          const p = cur.byCode[k];
          return k + ' → ' + (p.name ? p.name + ' / ' : '') + p.login + ' | ' + (p.station || '');
        });
      const nameSample = Object.keys(cur.byLogin || {})
        .slice(0, 12)
        .map(function (k) {
          return k + ' → ' + cur.byLogin[k];
        });
      return {
        script: SCRIPT_LABEL,
        version: VERSION,
        side: 'control-tower',
        url: location.href,
        onAssignments: onAssignments,
        scrape: lastScrape,
        identity: identityDebug,
        rosterStations: Object.keys(cur.byCode || {}).length,
        namedLogins: Object.keys(cur.byLogin || {}).length,
        nameSample: nameSample,
        rosterTs: cur.ts ? fmtWhen(cur.ts) : null,
        installUrl: SCRIPT_UPDATE_URL,
        sample: sample,
        tip: 'Click the green check to copy debug and reload names. Install link is on the AVA panel.',
      };
    }

    function ensureCtCheck() {
      let pill = document.getElementById('mem3-andon-ct-pill');
      if (pill) return pill;
      pill = document.createElement('button');
      pill.id = 'mem3-andon-ct-pill';
      pill.type = 'button';
      pill.textContent = '✓';
      pill.title = 'Andon roster · click = copy debug + reload names';
      pill.setAttribute('aria-label', 'Andon roster check: copy debug and reload names');
      pill.style.cssText =
        'position:fixed;bottom:12px;right:12px;z-index:999999;width:36px;height:36px;padding:0;' +
        'border-radius:50%;border:2px solid #1a7a3a;background:#1f8f45;color:#fff;' +
        'font:700 18px/1 Arial,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35)';
      pill.onclick = function () {
        const mark = pill.textContent;
        pill.textContent = '…';
        pill.style.background = '#2a6b3c';
        loadEmployeeRoster();
        copyText(JSON.stringify(buildCtDebugPayload(), null, 2))
          .then(function () {
            pill.textContent = '✓';
            pill.style.background = '#1f8f45';
            pill.title = 'Copied debug · reloading names…';
            setTimeout(function () {
              tick();
              pill.title = 'Andon roster · click = copy debug + reload names';
            }, 1200);
          })
          .catch(function () {
            pill.textContent = mark || '✓';
            pill.style.background = '#a33';
            setTimeout(function () {
              pill.style.background = '#1f8f45';
              pill.title = 'Andon roster · click = copy debug + reload names';
            }, 1500);
          });
      };
      document.body.appendChild(pill);
      return pill;
    }

    function tick() {
      if (!document.body) return;
      scrapeProductivityTips();
      const byCode = applyNamesToBoard(scrapeRoster());
      if (Object.keys(byCode).length || Object.keys(byLoginNames).length) saveRoster(byCode, byLoginNames);

      const R = loadRoster();
      const n = Object.keys(byCode).length || Object.keys(R.byCode || {}).length;
      const named = Object.keys(byLoginNames).length || Object.keys(R.byLogin || {}).length;
      const onAssignments = /assignments/i.test(location.pathname);
      const pill = ensureCtCheck();
      const ok = named > 0 && n > 0 && onAssignments;
      pill.style.background = ok ? '#1f8f45' : '#b8860b';
      pill.style.borderColor = ok ? '#1a7a3a' : '#8a6a00';
      pill.title =
        'Andon v' +
        VERSION +
        ' · ' +
        n +
        ' stations · ' +
        named +
        ' names' +
        (onAssignments ? '' : ' · open /MEM3/assignments') +
        ' · click = copy debug + reload names';
    }

    installNetHook();
    loadEmployeeRoster();
    setTimeout(loadEmployeeRoster, 4000);
    setInterval(loadEmployeeRoster, 60 * 1000);
    startSilentUpdates();
    setInterval(tick, 2500);
    tick();
    return;
  }

  /* ========== AVA: mount in empty Observer col ========== */
  let andons = Object.create(null); // key station|type → record
  let mountCol = null;
  let root = null;
  let lastDebug = {};

  function scrapeAndons() {
    if (!document.body) return [];
    const headers = [];
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (root && root.contains(n.parentElement)) return NodeFilter.FILTER_REJECT;
        const t = n.nodeValue;
        if (t && /^\s*ws-[A-Za-z0-9]+(-[A-Za-z0-9]+)+\s*$/i.test(t)) return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    let node;
    while ((node = tw.nextNode())) headers.push(node.parentElement);

    const seen = Object.create(null);
    const list = [];
    const UNIT = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5 };

    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;
      const st = h.textContent.trim();
      let card = h;
      for (let up = 0; up < 6 && card.parentElement; up++) {
        if (/(second|minute|hour|day)/i.test(card.innerText) && /process/i.test(card.innerText)) break;
        const parent = card.parentElement;
        if ((parent.innerText.match(/\bws-[A-Za-z0-9]+-/gi) || []).length > 1) break;
        card = parent;
      }
      const lines = (card.innerText || '')
        .split('\n')
        .map(function (x) {
          return x.trim();
        })
        .filter(Boolean);
      const pIdx = lines.findIndex(function (x) {
        return /^process\s*-/i.test(x);
      });
      const process = pIdx >= 0 ? lines[pIdx].replace(/^process\s*-\s*/i, '') : '';
      const body = (pIdx >= 0 ? lines.slice(0, pIdx) : lines).filter(function (x) {
        return x !== st;
      });
      const type =
        body
          .filter(function (x) {
            return !/^\d+$/.test(x) && !/^(second|minute|hour|day)\(s\)$/i.test(x);
          })
          .join(' ')
          .replace(/\d+\s*(second|minute|hour|day)\(s\)/gi, '')
          .replace(/\b(just now|\d+\s*\w+\s+ago)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 80) || 'Andon';
      const em = body.join(' ').match(/(\d+)\s*(second|minute|hour|day)/i);
      const raised = em ? now() - Number(em[1]) * UNIT[em[2].toLowerCase()] : now();
      const id = st + '|' + type;
      if (seen[id]) continue;
      seen[id] = true;

      const prev = andons[id];
      const rec = {
        id: id,
        station: st,
        type: type,
        process: process,
        raisedAt: prev && prev.raisedAt ? Math.min(prev.raisedAt, raised) : raised,
        lastSeen: now(),
      };
      andons[id] = rec;
      list.push(rec);
    }

    // Drop cards gone for >15s
    const keys = Object.keys(andons);
    for (let i = 0; i < keys.length; i++) {
      if (!seen[keys[i]] && now() - andons[keys[i]].lastSeen > 15000) delete andons[keys[i]];
    }
    return list.length ? list : Object.keys(andons).map(function (k) {
      return andons[k];
    });
  }

  function findMountCol() {
    const exact = document.querySelector(
      '#root > div > div:nth-of-type(2) > div > div > div:nth-of-type(3) > div.col'
    );
    if (exact) return exact;

    const rows = document.querySelectorAll('#root div.row');
    if (rows.length >= 3) {
      const col = rows[2].querySelector(':scope > div.col');
      if (col) return col;
    }

    const cols = document.querySelectorAll('#root div.col');
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (col.querySelector('#mem3-andon-dash')) return col;
      const html = (col.innerHTML || '').replace(/\s+/g, '').toLowerCase();
      if (
        html === '<span>&nbsp;</span>' ||
        html === '<span>\u00a0</span>' ||
        html === '<span></span>' ||
        html === '&nbsp;'
      ) {
        return col;
      }
    }
    return null;
  }

  function ensureMount() {
    const col = findMountCol();
    if (!col) return null;
    if (mountCol === col && root && col.contains(root)) return root;

    mountCol = col;
    col.innerHTML = '';
    col.style.overflow = 'hidden';
    col.style.maxHeight = DASH_H;
    col.style.height = DASH_H;

    root = document.createElement('div');
    root.id = 'mem3-andon-dash';
    root.style.cssText =
      'background:#121820;color:#eee;font:11px/1.25 Arial,sans-serif;border:1px solid #ff9900;' +
      'border-radius:8px;padding:6px 8px;box-sizing:border-box;width:100%;height:100%;' +
      'max-height:100%;min-height:0;display:flex;flex-direction:column;gap:6px;overflow:hidden';
    if (!document.getElementById('mem3-andon-scroll-style')) {
      const st = document.createElement('style');
      st.id = 'mem3-andon-scroll-style';
      st.textContent =
        '#mem3-andon-dash, #mem3-andon-dash * { box-sizing:border-box; }' +
        '#mem3-andon-dash .mem3-scroll {' +
        'overflow-x:hidden;overflow-y:auto;-webkit-overflow-scrolling:touch;' +
        'overscroll-behavior:contain;min-height:0;}' +
        '#mem3-andon-dash .mem3-scroll::-webkit-scrollbar{width:6px;}' +
        '#mem3-andon-dash .mem3-scroll::-webkit-scrollbar-thumb{background:#456;border-radius:3px;}' +
        '#mem3-andon-dash .mem3-tile{min-height:0;height:100%;max-height:100%;overflow:hidden;}' +
        '#mem3-andon-dash .mem3-grid{min-height:0;height:100%;}';
      document.documentElement.appendChild(st);
    }
    col.appendChild(root);
    return root;
  }

  function enrichRows(rows, roster) {
    return rows.map(function (r) {
      const aa = lookup(r.station, roster);
      const place = lineSide(r.station);
      const openMs = now() - r.raisedAt;
      return {
        id: r.id || r.station + '|' + r.type,
        station: r.station,
        type: r.type,
        process: r.process || '',
        raisedAt: r.raisedAt,
        openMs: openMs,
        login: aa.login || '',
        name: cleanPersonName(aa.name || ''),
        key: aa.key,
        matched: !!aa.login,
        line: place.line,
        side: place.side,
        label: place.label,
        cret: place.cret,
        tier: tierColor(openMs),
      };
    });
  }

  function shortName(r) {
    const name = cleanPersonName(r && r.name);
    if (name) {
      // "Last, First" → "First Last"
      const m = name.match(/^([^,]+),\s*([^\s]+)/);
      if (m) return (m[2] + ' ' + m[1]).slice(0, 18);
      return name.slice(0, 18);
    }
    return r && r.login ? String(r.login).slice(0, 14) : '—';
  }

  function shortType(t) {
    return String(t || '')
      .replace(/^I HAVE /i, '')
      .replace(/^I NEED /i, '')
      .replace(/\s*\([^)]*\)\s*$/, '')
      .slice(0, 22);
  }

  function shortStation(r) {
    if (r && r.key) return String(r.key);
    const fromAva = avaKey(r && r.station);
    if (fromAva) return fromAva;
    return String((r && r.station) || '—').replace(/^ws-[A-Z0-9]+-/i, '').slice(0, 12);
  }

  function lineStats(enriched) {
    return CRET_LINES.map(function (line) {
      const onLine = enriched.filter(function (r) {
        return r.cret && r.line === line;
      });
      const odd = onLine.filter(function (r) {
        return r.side === 'Odd';
      });
      const even = onLine.filter(function (r) {
        return r.side === 'Even';
      });
      return { line: line, total: onLine.length, odd: odd, even: even, all: onLine };
    });
  }

  function sideSeries(stats) {
    const out = [];
    for (let i = 0; i < stats.length; i++) {
      const g = stats[i];
      out.push({ key: sideCode(g.line, 'Odd'), label: sideCode(g.line, 'Odd'), n: g.odd.length, color: '#4a9eda', list: g.odd, line: g.line, side: 'Odd' });
      out.push({ key: sideCode(g.line, 'Even'), label: sideCode(g.line, 'Even'), n: g.even.length, color: '#ff9900', list: g.even, line: g.line, side: 'Even' });
    }
    return out;
  }

  function svgGroupedBars(stats) {
    const series = sideSeries(stats);
    const W = 520;
    const H = 120;
    const padL = 22;
    const padB = 20;
    const padT = 10;
    const padR = 8;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    let maxV = 1;
    for (let i = 0; i < series.length; i++) maxV = Math.max(maxV, series[i].n);
    const slotW = plotW / series.length;
    const barW = Math.max(10, slotW * 0.55);
    let bars = '';
    let labels = '';
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      const cx = padL + slotW * i + slotW / 2;
      const h = (s.n / maxV) * plotH;
      const x = cx - barW / 2;
      const y = padT + plotH - h;
      bars +=
        '<rect x="' +
        x +
        '" y="' +
        y +
        '" width="' +
        barW +
        '" height="' +
        Math.max(h, s.n ? 2 : 0) +
        '" fill="' +
        s.color +
        '" rx="2"/>';
      if (s.n) {
        bars +=
          '<text x="' +
          cx +
          '" y="' +
          (y - 2) +
          '" text-anchor="middle" fill="#cde" font-size="9">' +
          s.n +
          '</text>';
      }
      labels +=
        '<text x="' +
        cx +
        '" y="' +
        (H - 5) +
        '" text-anchor="middle" fill="#9ab" font-size="8">' +
        sideCode(s.line, s.side) +
        '</text>';
    }
    let grid = '';
    for (let t = 0; t <= maxV; t++) {
      if (maxV > 4 && t % Math.ceil(maxV / 3) !== 0 && t !== maxV) continue;
      const y = padT + plotH - (t / maxV) * plotH;
      grid +=
        '<line x1="' +
        padL +
        '" y1="' +
        y +
        '" x2="' +
        (W - padR) +
        '" y2="' +
        y +
        '" stroke="#2c3a4f" stroke-width="1"/>' +
        '<text x="' +
        (padL - 3) +
        '" y="' +
        (y + 3) +
        '" text-anchor="end" fill="#678" font-size="9">' +
        t +
        '</text>';
    }
    return (
      '<svg viewBox="0 0 ' +
      W +
      ' ' +
      H +
      '" width="100%" height="120" preserveAspectRatio="xMidYMid meet" style="display:block">' +
      grid +
      bars +
      labels +
      '</svg>'
    );
  }

  function miniChip(r) {
    const st = shortStation(r);
    const typ = shortType(r.type) || 'Andon';
    const dur = fmtOpen(r.openMs).replace(/ (\d+)s/, '');
    const who = (r.name ? r.name + ' / ' : '') + (r.login || 'UNASSIGNED');
    return (
      '<div title="' +
      escHtml(who + ' · ' + st + ' · ' + (r.type || '') + ' · ' + dur) +
      '" style="background:' +
      r.tier.bg +
      ';border-left:3px solid ' +
      r.tier.border +
      ';border-radius:4px;padding:3px 5px;margin:0 0 3px 0;min-width:0">' +
      '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:4px">' +
      '<span style="font-weight:800;font-size:10px;white-space:nowrap">' +
      escHtml(st) +
      '</span>' +
      '<span style="flex-shrink:0;font-weight:800;font-size:10px;white-space:nowrap">' +
      dur +
      '</span></div>' +
      '<div style="margin-top:1px;font-size:9px;font-weight:700;color:#ffe0b0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
      escHtml(typ) +
      '</div></div>'
    );
  }

  function sideTile(line, side, list, color) {
    const sorted = list.slice().sort(function (a, b) {
      return b.openMs - a.openMs;
    });
    const hot = list.filter(function (r) {
      return r.openMs >= 10 * 6e4;
    }).length;
    return (
      '<div class="mem3-tile" style="background:#1b2330;border:1px solid ' +
      (hot ? '#a33' : '#2c3a4f') +
      ';border-radius:6px;padding:5px 6px;display:flex;flex-direction:column;min-height:0;height:100%;max-height:100%;overflow:hidden">' +
      '<div style="flex:0 0 auto;display:flex;align-items:baseline;gap:5px;margin-bottom:3px">' +
      '<span style="font-weight:800;font-size:11px;color:' +
      color +
      '">' +
      sideCode(line, side) +
      '</span>' +
      '<span style="color:#9ab;font-size:10px">' +
      list.length +
      '</span>' +
      (hot ? '<span style="color:#f66;font-size:9px;margin-left:auto">' + hot + ' hot</span>' : '') +
      '</div>' +
      '<div class="mem3-scroll" style="' +
      SCROLL_CSS +
      '">' +
      (sorted.length
        ? sorted.map(miniChip).join('')
        : '<div style="color:#456;font-size:10px;padding:6px 0;text-align:center">Clear</div>') +
      '</div></div>'
    );
  }

  function lineBoard(enriched) {
    const stats = lineStats(enriched);
    const series = sideSeries(stats);
    const other = enriched.filter(function (r) {
      return !r.cret || CRET_LINES.indexOf(r.line) === -1;
    });

    let html =
      '<div style="flex:1;min-height:0;height:100%;max-height:100%;display:flex;flex-direction:column;gap:6px;overflow:hidden">' +
      '<div style="flex:0 0 auto;background:#1b2330;border:1px solid #2c3a4f;border-radius:6px;padding:4px 6px 2px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0">' +
      '<span style="font-weight:800;color:#ff9900;font-size:10px">COUNT BY SIDE · EACH LINE ODD / EVEN</span>' +
      '<span style="color:#9ab;font-size:9px"><span style="color:#4a9eda">■</span> Odd &nbsp;<span style="color:#ff9900">■</span> Even</span>' +
      '</div>' +
      svgGroupedBars(stats) +
      '</div>';

    // 8 equal tiles — each scrolls its own list when content overflows
    html +=
      '<div class="mem3-grid" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:' +
      SIDE_GAP +
      ';flex:1;min-height:0;height:100%;overflow:hidden;align-content:stretch">' ;
    for (let i = 0; i < series.length; i++) {
      const s = series[i];
      html += sideTile(s.line, s.side, s.list, s.color);
    }
    html += '</div>';

    if (other.length) {
      html +=
        '<div style="flex:0 0 auto;color:#9ab;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' +
        other.length +
        ' other/non-CRET · ' +
        other
          .slice(0, 3)
          .map(function (r) {
            return shortName(r) + ' ' + fmtOpen(r.openMs).replace(/ (\d+)s/, '');
          })
          .join(' · ') +
        (other.length > 3 ? ' · +' + (other.length - 3) : '') +
        '</div>';
    }
    html += '</div>';
    return html;
  }

  function oldestPanel(enriched) {
    const sorted = enriched.slice().sort(function (a, b) {
      return b.openMs - a.openMs;
    });
    let rowsHtml = '';
    if (!sorted.length) {
      rowsHtml = '<div style="color:#567;padding:8px 0;text-align:center">No active andons</div>';
    } else {
      for (let i = 0; i < sorted.length; i++) {
        const r = sorted[i];
        const name = cleanPersonName(r.name);
        const st = shortStation(r);
        const place = (r.label ? r.label + ' · ' : '') + st;
        const typ = shortType(r.type) || 'Andon';
        const who = name
          ? escHtml(name) +
            (r.login
              ? '<span style="color:#9ab;font-weight:600"> · ' + escHtml(r.login) + '</span>'
              : '')
          : '<span style="color:#ffcc80">' + escHtml(r.login || 'UNASSIGNED') + '</span>';
        rowsHtml +=
          '<div style="background:' +
          r.tier.bg +
          ';border-left:3px solid ' +
          r.tier.border +
          ';border-radius:5px;padding:5px 6px;margin:0 0 5px 0">' +
          '<div style="display:flex;justify-content:space-between;gap:6px;align-items:flex-start">' +
          '<div style="min-width:0;flex:1;font-weight:800;font-size:12px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          escHtml(place) +
          '</div>' +
          '<div style="flex-shrink:0;font-weight:800;font-size:11px;white-space:nowrap">' +
          fmtOpen(r.openMs).replace(/ (\d+)s/, '') +
          '</div></div>' +
          '<div style="margin-top:3px;font-size:11px;font-weight:800;color:#ffe0b0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          escHtml(typ) +
          '</div>' +
          '<div style="margin-top:2px;font-size:9px;font-weight:600;color:#9ab;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
          who +
          '</div></div>';
      }
    }
    return (
      '<div style="height:100%;max-height:100%;min-height:0;display:flex;flex-direction:column;background:#1b2330;border:1px solid #2c3a4f;border-radius:6px;padding:6px;overflow:hidden">' +
      '<div style="flex:0 0 auto;display:flex;align-items:baseline;gap:6px;margin-bottom:6px">' +
      '<span style="font-weight:800;color:#ff9900;font-size:11px">OLDEST</span>' +
      '<span style="color:#9ab;font-size:9px">station · issue · name</span>' +
      '<span style="margin-left:auto;color:#678;font-size:9px">' +
      sorted.length +
      '</span>' +
      '</div>' +
      '<div class="mem3-scroll" style="' +
      SCROLL_CSS +
      '">' +
      rowsHtml +
      '</div></div>'
    );
  }

  function buildDebug(rows, roster) {
    const enriched = enrichRows(rows, roster);
    const sampleRoster = Object.keys(roster.byCode || {})
      .slice(0, 30)
      .map(function (k) {
        return {
          code: k,
          login: roster.byCode[k].login,
          name: roster.byCode[k].name || (roster.byLogin && roster.byLogin[String(roster.byCode[k].login).toLowerCase()]) || '',
          station: roster.byCode[k].station,
        };
      });
    return {
      script: SCRIPT_LABEL,
      version: VERSION,
      side: 'ava',
      url: location.href,
      path: location.pathname,
      mountFound: !!mountCol,
      andonCount: rows.length,
      rosterStations: Object.keys(roster.byCode || {}).length,
      namedLogins: Object.keys(roster.byLogin || {}).length,
      rosterTs: roster.ts ? fmtWhen(roster.ts) : null,
      matchedCount: enriched.filter(function (r) {
        return r.matched;
      }).length,
      namedCount: enriched.filter(function (r) {
        return !!r.name;
      }).length,
      byLine: CRET_LINES.map(function (line) {
        const onLine = enriched.filter(function (r) {
          return r.cret && r.line === line;
        });
        return {
          line: line,
          total: onLine.length,
          odd: onLine.filter(function (r) {
            return r.side === 'Odd';
          }).length,
          even: onLine.filter(function (r) {
            return r.side === 'Even';
          }).length,
        };
      }),
      sampleAndons: enriched.slice(0, 20).map(function (r) {
        return {
          station: r.station,
          key: r.key,
          line: r.label,
          type: r.type,
          login: r.login || null,
          name: r.name || null,
          raisedAt: fmtWhen(r.raisedAt),
          matched: r.matched,
        };
      }),
      sampleRoster: sampleRoster,
      shift: currentShift(),
      shiftSync: loadShiftSync(),
      shiftFolder: SP_FOLDER_URL,
      shiftEpisodes: (function () {
        const shift = currentShift();
        const store = loadShiftStore();
        return shiftEpisodeStats(store[shift.id]);
      })(),
      master: {
        weAreMaster: weAreMaster,
        local: loadMasterSession(),
        remote: remoteMaster,
        label: masterStatusLabel(),
      },
      tip: 'Only the master writes SharePoint. Become master with password MEM3 (takes over). Clears sync when master.',
    };
  }

  function render() {
    const host = ensureMount();
    if (!host) return;

    const rows = scrapeAndons().sort(function (a, b) {
      return a.raisedAt - b.raisedAt;
    });
    const roster = loadRoster();
    const stale = !roster.ts || now() - roster.ts > 15 * 60e3;
    const enriched = enrichRows(rows, roster);
    const shift = trackShiftActivity(enriched);
    refreshMasterStatus(false).then(function () {
      if (weAreMaster) syncShiftToSharePoint(false);
    });
    lastDebug = buildDebug(rows, roster);

    const matched = enriched.filter(function (r) {
      return r.matched;
    }).length;
    const named = enriched.filter(function (r) {
      return !!r.name;
    }).length;
    const oldest = enriched.length
      ? enriched.reduce(function (a, b) {
          return a.openMs > b.openMs ? a : b;
        })
      : null;
    const sync = loadShiftSync();
    const syncColor = !weAreMaster ? '#9ab' : !sync.at ? '#9ab' : sync.ok ? '#8f8' : '#f66';
    const masterColor = weAreMaster ? '#8f8' : '#ffcc80';

    const btnCss =
      'cursor:pointer;background:#111;color:#ff9900;border:1px solid #664400;border-radius:3px;padding:2px 7px;font-size:10px;line-height:1.2;white-space:nowrap';
    const metaSep =
      '<span style="color:#456;font-size:10px;user-select:none">·</span>';

    let body =
      '<div style="flex:0 0 auto;display:flex;flex-direction:column;gap:3px;min-height:0">' +
      '<div style="display:flex;gap:8px;align-items:center;min-height:0;flex-wrap:nowrap">' +
      '<div style="display:flex;flex-direction:column;gap:0;min-width:0;line-height:1.15">' +
      '<b style="color:#ff9900;font-size:12px;white-space:nowrap">' +
      escHtml(SCRIPT_LABEL) +
      '</b>' +
      '<span style="color:#7a8a9a;font-size:9px;white-space:nowrap">developed by abelrigm · v' +
      VERSION +
      '</span>' +
      '</div>' +
      '<div style="margin-left:auto;display:flex;gap:4px;align-items:center;flex:0 0 auto">' +
      '<button type="button" id="mem3-andon-copy" style="' +
      btnCss +
      '">Debug</button>' +
      '<button type="button" id="mem3-andon-become-master" style="' +
      btnCss +
      '" title="Only the master writes SharePoint AVA Record (password MEM3)">' +
      (weAreMaster ? 'Reclaim' : 'Master') +
      '</button>' +
      '<button type="button" id="mem3-andon-save-shift" style="' +
      btnCss +
      '"' +
      (weAreMaster ? '' : ' title="Become master to save"') +
      '>Save</button>' +
      '<button type="button" id="mem3-andon-open-folder" style="' +
      btnCss +
      '" title="Open AVA Record folder">Folder</button>' +
      '<button type="button" id="mem3-andon-share" style="' +
      btnCss +
      '" title="Copy install / update URL">Install</button>' +
      '</div></div>' +
      '<div style="display:flex;gap:6px;align-items:center;flex-wrap:nowrap;min-width:0;overflow:hidden;color:#c8d0d8;font-size:10px">' +
      '<span style="white-space:nowrap">' +
      rows.length +
      ' open · ' +
      matched +
      ' matched · ' +
      named +
      ' named</span>' +
      metaSep +
      '<span style="color:' +
      masterColor +
      ';white-space:nowrap" title="Only the master writes SharePoint AVA Record">' +
      escHtml(masterStatusLabel()) +
      '</span>' +
      metaSep +
      '<a href="' +
      SP_FOLDER_URL +
      '" target="_blank" title="' +
      escHtml(shift.label + ' → ' + shift.fileName) +
      (sync.error ? ' · ' + sync.error : '') +
      '" style="color:' +
      syncColor +
      ';text-decoration:none;white-space:nowrap">' +
      escHtml(shiftSyncLabel()) +
      '</a>' +
      (oldest
        ? metaSep +
          '<span style="color:#f90;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0">oldest ' +
          fmtOpen(oldest.openMs).replace(/ (\d+)s/, '') +
          ' ' +
          escHtml(oldest.label) +
          '</span>'
        : '') +
      '</div></div>';

    if (!/\/observer/i.test(location.pathname)) {
      body +=
        '<div style="flex:0 0 auto;color:#d8c070;padding:1px 2px;font-size:10px">Open AVA <b>Observer</b> for live andons.</div>';
    }
    if (!Object.keys(roster.byCode || {}).length) {
      body +=
        '<div style="flex:0 0 auto;color:#f0a0a0;padding:1px 2px;font-size:10px">No CT roster — open <a href="' +
        CT_URL +
        '" target="_blank" style="color:#ffcc80">Assignments</a>.</div>';
    } else if (stale) {
      body +=
        '<div style="flex:0 0 auto;color:#f0a0a0;padding:1px 2px;font-size:10px">CT roster stale — keep <a href="' +
        CT_URL +
        '" target="_blank" style="color:#ffcc80">Assignments</a> open.</div>';
    } else if (matched && !named) {
      body +=
        '<div style="flex:0 0 auto;color:#d8c070;padding:1px 2px;font-size:10px">Logins matched, but 0 names — on CT Assignments click the green ✓.</div>';
    }

    if (!rows.length) {
      body +=
        '<div style="flex:1;display:flex;align-items:center;justify-content:center;color:#9ab;border:1px dashed #345;border-radius:6px">No active andons</div>';
    } else {
      body +=
        '<div style="flex:1;min-height:0;height:100%;max-height:100%;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:6px;overflow:hidden;align-items:stretch">' +
        '<div style="min-width:0;min-height:0;height:100%;max-height:100%;overflow:hidden;display:flex;flex-direction:column">' +
        lineBoard(enriched) +
        '</div>' +
        '<div style="min-width:0;min-height:0;height:100%;max-height:100%;overflow:hidden;display:flex;flex-direction:column">' +
        oldestPanel(enriched) +
        '</div></div>';
    }

    host.innerHTML = body;

    const btn = host.querySelector('#mem3-andon-copy');
    if (btn) {
      btn.onclick = function () {
        lastDebug = buildDebug(rows, loadRoster());
        copyText(JSON.stringify(lastDebug, null, 2))
          .then(function () {
            btn.textContent = 'Copied';
            setTimeout(function () {
            btn.textContent = 'Debug';
          }, 1200);
          })
          .catch(function () {
            btn.textContent = 'Fail';
            setTimeout(function () {
              btn.textContent = 'Debug';
            }, 1500);
          });
      };
    }
    const share = host.querySelector('#mem3-andon-share');
    if (share) {
      share.onclick = function () {
        copyText(SCRIPT_UPDATE_URL).then(function () {
          share.textContent = 'Copied';
          setTimeout(function () {
            share.textContent = 'Install';
          }, 1200);
        });
      };
    }
    const openFolder = host.querySelector('#mem3-andon-open-folder');
    if (openFolder) {
      openFolder.onclick = function () {
        try {
          GM_openInTab(SP_FOLDER_URL, { active: true });
        } catch (e) {
          window.open(SP_FOLDER_URL, '_blank');
        }
      };
    }
    const become = host.querySelector('#mem3-andon-become-master');
    if (become) {
      become.onclick = function () {
        become.disabled = true;
        become.textContent = '…';
        becomeMaster()
          .then(function (res) {
            if (res && res.cancelled) {
              become.textContent = weAreMaster ? 'Reclaim' : 'Master';
              become.disabled = false;
              return;
            }
            if (!res || !res.ok) {
              become.textContent = 'Fail';
              if (res && res.error && res.error !== 'bad password') {
                window.alert(res.error);
              }
              setTimeout(function () {
                render();
              }, 1200);
              return;
            }
            become.textContent = 'You';
            setTimeout(function () {
              render();
            }, 800);
          })
          .catch(function (err) {
            become.textContent = 'Fail';
            window.alert('Could not become master: ' + (err && err.message ? err.message : String(err)));
            setTimeout(function () {
              render();
            }, 1200);
          });
      };
    }
    const saveShift = host.querySelector('#mem3-andon-save-shift');
    if (saveShift) {
      saveShift.onclick = function () {
        if (!weAreMaster) {
          window.alert('Only the master can write SharePoint. Click Master (password MEM3).');
          return;
        }
        saveShift.textContent = '…';
        syncShiftToSharePoint(true).then(function (info) {
          saveShift.textContent = info && info.ok ? 'Saved' : 'Fail';
          setTimeout(function () {
            saveShift.textContent = 'Save';
            render();
          }, 1200);
        });
      };
    }

    GM_setValue('avaHeartbeat', now());
  }

  startSilentUpdates();
  refreshMasterStatus(true);
  setInterval(render, 2000);
  setInterval(function () {
    refreshMasterStatus(true).then(function () {
      if (weAreMaster) syncShiftToSharePoint(false);
    });
  }, SHIFT_SYNC_MS);
  GM_addValueChangeListener('roster', function () {
    render();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
