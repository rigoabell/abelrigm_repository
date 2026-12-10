// ==UserScript==
// @name         MEM3 AVA Andon Dashboard
// @namespace    mem3-andon-tracker
// @version      3.4.0
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @description  One-screen AVA Observer andon analytics (graphs + Line Odd/Even) with name/login from Control Tower. Sized for 150% display scale. No scroll.
// @author       abelrigm
// @match        https://prod-na.ava.robotics.amazon.dev/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/assignments*
// @match        https://control-tower.meta.amazon.dev/MEM3/*
// @match        https://control-tower.meta.amazon.dev/MEM3/assignments*
// @connect      raw.githubusercontent.com
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_setClipboard
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @run-at       document-idle
// ==/UserScript==

/*
  Keep Control Tower → MEM3 → Assignments open in another tab (same browser profile).
  Disable the older "MEM3 AVA Andon ↔ Control Tower Matcher".

  Share / install from the raw main URL (same as @updateURL). Installed copies
  poll that file every 5 minutes and prompt when @version on main is newer.

  AVA mounts into the empty Observer column:
    #root … div:nth-of-type(3) > div.col  (the col that is only &nbsp;)
*/

(function () {
  'use strict';

  const VERSION = '3.4.0';
  const SCRIPT_LABEL = 'MEM3 AVA Andon Dashboard';
  const PERSON_NAME_RE = /^[A-Za-z][A-Za-z'`. -]*,\s*[A-Za-z][A-Za-z'`. -]*$/;
  const CRET_LINES = [1, 2, 3, 4];
  // Fit one screen at ~150% OS/browser scale (effective CSS viewport is smaller).
  const DASH_H = 'min(58vh, 420px)';
  const CHIP_PER_SIDE = 2;
  const SCRIPT_UPDATE_URL =
    'https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js';
  const SCRIPT_UPDATE_MS = 5 * 60 * 1000;
  const UPDATE_PROMPT_ID = 'mem3-andon-update-prompt';
  let promptedUpdateVer = '';
  const TZ = 'America/Chicago';
  const CT_URL = 'https://beta.control-tower.meta.amazon.dev/MEM3/assignments';
  const isAVA = /ava\.robotics/.test(location.host);
  const now = () => Date.now();
  const strip0 = (x) => String(x).replace(/^0+(?=\d)/, '');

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
    return !s || /^(none|null|n\/a|-|—|unassigned)$/i.test(s);
  }

  function looksLikeLogin(text) {
    // Same rule as Productivity Panel for CT board anchors, plus badge numbers.
    const s = String(text || '').trim();
    if (isBlankLogin(s)) return false;
    if (/^[a-z][a-z0-9._-]{2,31}$/i.test(s)) return true;
    if (/^\d{6,12}$/.test(s)) return true;
    return false;
  }

  function cleanStationText(text) {
    let station = String(text || '').replace(/\s+/g, ' ').trim();
    station = station.replace(/\s+No UPH for\b.*$/i, '');
    station = station.replace(/\s+\d+(?:\.\d+)?\s+UPH\b.*$/i, '');
    station = station.replace(/\s+\d+(?:\.\d+)?%\s+IDLE\b.*$/i, '');
    station = station.replace(/\s+[—–-]\s+IDLE\b.*$/i, '');
    station = station.replace(/\s+IDLE NOW\b.*$/i, '');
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

  function cleanPersonName(n) {
    return String(n || '')
      .replace(/\s*Status\b.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function loadRoster() {
    const raw = GM_getValue('roster', null);
    if (!raw || typeof raw !== 'object') return { ts: 0, byCode: {}, byLogin: {}, stations: 0 };
    if (raw.byCode) {
      return {
        ts: raw.ts || 0,
        byCode: raw.byCode || {},
        byLogin: raw.byLogin || {},
        stations: raw.stations || Object.keys(raw.byCode || {}).length,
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
          station: String(rec.station || ''),
        };
      }
    }
    return { ts: raw.ts || 0, byCode: byCode, byLogin: byLogin, stations: Object.keys(byCode).length };
  }

  function saveRoster(byCode, byLogin) {
    const names = byLogin || Object.create(null);
    const codes = Object.keys(byCode);
    for (let i = 0; i < codes.length; i++) {
      const p = byCode[codes[i]];
      if (!p || !p.login) continue;
      const key = String(p.login).toLowerCase();
      if (p.name) names[key] = cleanPersonName(p.name);
      else if (names[key] && !p.name) p.name = names[key];
    }
    GM_setValue('roster', {
      ts: now(),
      byCode: byCode,
      byLogin: names,
      stations: codes.length,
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
        if (src.indexOf('MEM3 AVA Andon Dashboard') === -1) return;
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
      if (isBlankLogin(login)) return 0;
      const codes = stationCodes(stationText);
      if (!codes.length) return 0;
      rememberName(login, name);
      const resolved =
        cleanPersonName(name) || byLoginNames[String(login).toLowerCase()] || '';
      const person = {
        login: String(login).trim(),
        name: resolved,
        station: String(stationText || '').slice(0, 200),
      };
      for (let i = 0; i < codes.length; i++) byCode[codes[i]] = person;
      return codes.length;
    }

    function stationFromRow(anchor, login) {
      const tr = anchor && anchor.closest ? anchor.closest('tr') : null;
      let station = tr ? String(tr.innerText || tr.textContent || '') : '';
      station = station.replace(/\s+/g, ' ').trim();
      if (login && station) {
        const idx = station.toLowerCase().lastIndexOf(String(login).toLowerCase());
        if (idx !== -1) station = station.slice(0, idx) + station.slice(idx + login.length);
        station = cleanStationText(station);
      }
      return station;
    }

    function nameFromRow(anchor, login) {
      const tr = anchor && anchor.closest ? anchor.closest('tr') : null;
      if (!tr) return '';
      const img = tr.querySelector('img[alt]');
      if (img) {
        const alt = cleanPersonName(img.getAttribute('alt') || '');
        if (alt && !looksLikeLogin(alt) && alt.length >= 3 && alt.length < 80) return alt;
      }
      const titled = cleanPersonName(anchor.getAttribute('title') || anchor.getAttribute('aria-label') || '');
      if (titled && titled.toLowerCase() !== String(login).toLowerCase() && !looksLikeLogin(titled)) {
        return titled;
      }
      const text = (tr.innerText || '').replace(/\s+/g, ' ').trim();
      const comma = text.match(/\b([A-Za-z][A-Za-z'`. -]{1,40},\s*[A-Za-z][A-Za-z'`. -]{1,40})\b/);
      if (comma && PERSON_NAME_RE.test(comma[1])) return cleanPersonName(comma[1]);
      return '';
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

    // Also harvest assignment / roster JSON if the page loads it
    function walkHarvest(node, byCode, depth) {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) walkHarvest(node[i], byCode, depth + 1);
        return;
      }
      let login = '';
      let station = '';
      let name = '';
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = node[k];
        if (v && typeof v === 'object') {
          walkHarvest(v, byCode, depth + 1);
          continue;
        }
        if (v == null) continue;
        const s = String(v).trim();
        if (!s || s.length > 200) continue;
        if (/^(login|alias|userlogin|employeelogin|user|username)$/i.test(k) && looksLikeLogin(s)) login = s;
        else if (/^(name|fullname|employeename|associatename|displayname)$/i.test(k)) {
          if (PERSON_NAME_RE.test(s) || (/[A-Za-z]/.test(s) && s.length < 80 && !looksLikeLogin(s))) name = s;
        } else if (/station|location|workstation/i.test(k) && stationCodes(s).length) station = s;
        else if (/Station\s+\d+\s*[-–]\s*\d+/i.test(s) || /^\d+\s*[-–]\s*\d+$/.test(s)) station = station || s;
      }
      if (login && name) rememberName(login, name);
      if (login && station) addCodes(byCode, login, name, station);
    }

    function installNetHook() {
      const merge = function (body) {
        try {
          if (typeof body !== 'string' || body.length > 4e6 || !/^\s*[\[{]/.test(body)) return;
          const j = JSON.parse(body);
          const byCode = scrapeRoster();
          walkHarvest(j, byCode, 0);
          if (Object.keys(byCode).length) saveRoster(byCode, byLoginNames);
        } catch (e) { /* ignore */ }
      };
      try {
        const of = window.fetch;
        if (of && !of.__mem3Andon) {
          const patched = function () {
            const a = arguments;
            return of.apply(this, a).then(function (r) {
              try {
                r.clone()
                  .text()
                  .then(merge)
                  .catch(function () {});
              } catch (e) { /* ignore */ }
              return r;
            });
          };
          patched.__mem3Andon = true;
          window.fetch = patched;
        }
      } catch (e) { /* ignore */ }
      try {
        const proto = XMLHttpRequest.prototype;
        if (!proto.__mem3Andon) {
          const oo = proto.open;
          proto.open = function (m, u) {
            this.__mem3Url = u;
            return oo.apply(this, arguments);
          };
          const os = proto.send;
          proto.send = function () {
            this.addEventListener('load', function () {
              try {
                if (!this.responseType || this.responseType === 'text' || this.responseType === '') {
                  merge(this.responseText);
                }
              } catch (e) { /* ignore */ }
            });
            return os.apply(this, arguments);
          };
          proto.__mem3Andon = true;
        }
      } catch (e) { /* ignore */ }
    }

    function tick() {
      if (!document.body) return;
      const byCode = scrapeRoster();
      if (Object.keys(byCode).length) saveRoster(byCode, byLoginNames);

      const R = loadRoster();
      const n = Object.keys(byCode).length || Object.keys(R.byCode || {}).length;
      const named = Object.keys(byLoginNames).length || Object.keys(R.byLogin || {}).length;
      const onAssignments = /assignments/i.test(location.pathname);

      let pill = document.getElementById('mem3-andon-ct-pill');
      if (!pill) {
        pill = document.createElement('div');
        pill.id = 'mem3-andon-ct-pill';
        pill.style.cssText =
          'position:fixed;bottom:12px;left:12px;z-index:999999;background:#1b2330;color:#eee;' +
          'border:2px solid #ff9900;border-radius:6px;padding:8px 10px;font:12px Arial;max-width:320px';
        document.body.appendChild(pill);
      }
      pill.innerHTML =
        '<b>Andon roster</b> v' +
        VERSION +
        '<br>' +
        (onAssignments ? '' : '<span style="color:#f90">Open /MEM3/assignments</span><br>') +
        n +
        ' stations · ' +
        named +
        ' names → AVA' +
        '<br><span style="color:#9ab">anchors ' +
        lastScrape.anchors +
        ' · station ' +
        lastScrape.withStation +
        ' · named ' +
        (lastScrape.withName || 0) +
        '</span>' +
        '<br><button type="button" id="mem3-andon-ct-debug" style="margin-top:4px;cursor:pointer">Copy debug</button> ' +
        '<button type="button" id="mem3-andon-ct-share" style="margin-top:4px;cursor:pointer">Copy install link</button>';
      const btn = pill.querySelector('#mem3-andon-ct-debug');
      if (btn) {
        btn.onclick = function () {
          const cur = loadRoster();
          const sample = Object.keys(cur.byCode || {})
            .slice(0, 30)
            .map(function (k) {
              const p = cur.byCode[k];
              return k + ' → ' + (p.name ? p.name + ' / ' : '') + p.login + ' | ' + (p.station || '');
            });
          const payload = {
            script: SCRIPT_LABEL,
            version: VERSION,
            side: 'control-tower',
            url: location.href,
            onAssignments: onAssignments,
            scrape: lastScrape,
            rosterStations: Object.keys(cur.byCode || {}).length,
            namedLogins: Object.keys(cur.byLogin || {}).length,
            rosterTs: cur.ts ? fmtWhen(cur.ts) : null,
            installUrl: SCRIPT_UPDATE_URL,
            sample: sample,
            tip: 'anchors should be > 0 on Assignments. If anchors is 0, the board login links were not found.',
          };
          copyText(JSON.stringify(payload, null, 2)).then(function () {
            btn.textContent = 'Copied';
            setTimeout(function () {
              btn.textContent = 'Copy debug';
            }, 1200);
          });
        };
      }
      const share = pill.querySelector('#mem3-andon-ct-share');
      if (share) {
        share.onclick = function () {
          copyText(SCRIPT_UPDATE_URL).then(function () {
            share.textContent = 'Link copied';
            setTimeout(function () {
              share.textContent = 'Copy install link';
            }, 1200);
          });
        };
      }
    }

    installNetHook();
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
      'display:flex;flex-direction:column;gap:6px;overflow:hidden';
    col.appendChild(root);
    return root;
  }

  function enrichRows(rows, roster) {
    return rows.map(function (r) {
      const aa = lookup(r.station, roster);
      const place = lineSide(r.station);
      const openMs = now() - r.raisedAt;
      return {
        station: r.station,
        type: r.type,
        process: r.process || '',
        raisedAt: r.raisedAt,
        openMs: openMs,
        login: aa.login || '',
        name: aa.name || '',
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
    if (r.name) {
      // "Last, First" → "First Last" short, or keep Last
      const m = r.name.match(/^([^,]+),\s*([^\s]+)/);
      if (m) return (m[2] + ' ' + m[1]).slice(0, 18);
      return r.name.slice(0, 18);
    }
    return r.login ? r.login.slice(0, 14) : '—';
  }

  function shortType(t) {
    return String(t || '')
      .replace(/^I HAVE /i, '')
      .replace(/^I NEED /i, '')
      .slice(0, 22);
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

  function ageBuckets(enriched) {
    const b = [
      { key: '<5m', n: 0, color: '#4a9eda' },
      { key: '5–10', n: 0, color: '#e6c200' },
      { key: '10–15', n: 0, color: '#ff9900' },
      { key: '15m+', n: 0, color: '#ff4444' },
    ];
    for (let i = 0; i < enriched.length; i++) {
      const m = enriched[i].openMs / 6e4;
      if (m < 5) b[0].n++;
      else if (m < 10) b[1].n++;
      else if (m < 15) b[2].n++;
      else b[3].n++;
    }
    return b;
  }

  function svgGroupedBars(stats) {
    const W = 320;
    const H = 110;
    const padL = 22;
    const padB = 18;
    const padT = 8;
    const padR = 8;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    let maxV = 1;
    for (let i = 0; i < stats.length; i++) {
      maxV = Math.max(maxV, stats[i].odd.length, stats[i].even.length);
    }
    const groupW = plotW / stats.length;
    const barW = Math.max(8, groupW * 0.28);
    let bars = '';
    let labels = '';
    for (let i = 0; i < stats.length; i++) {
      const g = stats[i];
      const cx = padL + groupW * i + groupW / 2;
      const oddH = (g.odd.length / maxV) * plotH;
      const evenH = (g.even.length / maxV) * plotH;
      const oddX = cx - barW - 2;
      const evenX = cx + 2;
      const oddY = padT + plotH - oddH;
      const evenY = padT + plotH - evenH;
      bars +=
        '<rect x="' +
        oddX +
        '" y="' +
        oddY +
        '" width="' +
        barW +
        '" height="' +
        Math.max(oddH, g.odd.length ? 2 : 0) +
        '" fill="#4a9eda" rx="2"/>' +
        '<rect x="' +
        evenX +
        '" y="' +
        evenY +
        '" width="' +
        barW +
        '" height="' +
        Math.max(evenH, g.even.length ? 2 : 0) +
        '" fill="#ff9900" rx="2"/>';
      if (g.odd.length) {
        bars +=
          '<text x="' +
          (oddX + barW / 2) +
          '" y="' +
          (oddY - 2) +
          '" text-anchor="middle" fill="#cde" font-size="9">' +
          g.odd.length +
          '</text>';
      }
      if (g.even.length) {
        bars +=
          '<text x="' +
          (evenX + barW / 2) +
          '" y="' +
          (evenY - 2) +
          '" text-anchor="middle" fill="#cde" font-size="9">' +
          g.even.length +
          '</text>';
      }
      labels +=
        '<text x="' +
        cx +
        '" y="' +
        (H - 4) +
        '" text-anchor="middle" fill="#9ab" font-size="10">L' +
        g.line +
        '</text>';
    }
    // y axis ticks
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
      '" width="100%" height="110" preserveAspectRatio="xMidYMid meet" style="display:block">' +
      grid +
      bars +
      labels +
      '</svg>'
    );
  }

  function svgAgeDonut(buckets, total) {
    const S = 110;
    const cx = 55;
    const cy = 52;
    const r = 34;
    const stroke = 14;
    const circ = 2 * Math.PI * r;
    let offset = 0;
    let arcs = '';
    if (!total) {
      arcs =
        '<circle cx="' +
        cx +
        '" cy="' +
        cy +
        '" r="' +
        r +
        '" fill="none" stroke="#2c3a4f" stroke-width="' +
        stroke +
        '"/>';
    } else {
      for (let i = 0; i < buckets.length; i++) {
        const b = buckets[i];
        if (!b.n) continue;
        const len = (b.n / total) * circ;
        arcs +=
          '<circle cx="' +
          cx +
          '" cy="' +
          cy +
          '" r="' +
          r +
          '" fill="none" stroke="' +
          b.color +
          '" stroke-width="' +
          stroke +
          '" stroke-dasharray="' +
          len +
          ' ' +
          (circ - len) +
          '" stroke-dashoffset="' +
          -offset +
          '" transform="rotate(-90 ' +
          cx +
          ' ' +
          cy +
          ')"/>';
        offset += len;
      }
    }
    let legend = '';
    let lx = 8;
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      legend +=
        '<rect x="' +
        lx +
        '" y="100" width="7" height="7" fill="' +
        b.color +
        '" rx="1"/>' +
        '<text x="' +
        (lx + 9) +
        '" y="107" fill="#9ab" font-size="8">' +
        b.key +
        ' ' +
        b.n +
        '</text>';
      lx += 42;
    }
    return (
      '<svg viewBox="0 0 ' +
      S +
      ' 112" width="100%" height="110" preserveAspectRatio="xMidYMid meet" style="display:block">' +
      arcs +
      '<text x="' +
      cx +
      '" y="' +
      (cy - 2) +
      '" text-anchor="middle" fill="#fff" font-size="18" font-weight="800">' +
      total +
      '</text>' +
      '<text x="' +
      cx +
      '" y="' +
      (cy + 12) +
      '" text-anchor="middle" fill="#9ab" font-size="9">active</text>' +
      legend +
      '</svg>'
    );
  }

  function miniChip(r) {
    return (
      '<div title="' +
      escHtml((r.name ? r.name + ' / ' : '') + (r.login || 'UNASSIGNED') + ' · ' + r.type + ' · ' + r.station) +
      '" style="display:flex;align-items:center;gap:4px;background:' +
      r.tier.bg +
      ';border-left:3px solid ' +
      r.tier.border +
      ';border-radius:4px;padding:2px 5px;margin:0 0 3px 0;min-width:0">' +
      '<div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:700;font-size:10px">' +
      escHtml(shortName(r)) +
      (r.login && r.name ? ' · ' + escHtml(r.login.slice(0, 10)) : '') +
      '</div>' +
      '<div style="flex-shrink:0;font-weight:800;font-size:10px">' +
      fmtOpen(r.openMs).replace(/ (\d+)s/, '') +
      '</div></div>'
    );
  }

  function sideStack(label, list, color) {
    const sorted = list.slice().sort(function (a, b) {
      return b.openMs - a.openMs;
    });
    const show = sorted.slice(0, CHIP_PER_SIDE);
    const more = sorted.length - show.length;
    return (
      '<div style="flex:1;min-width:0">' +
      '<div style="display:flex;justify-content:space-between;color:' +
      color +
      ';font-weight:800;font-size:10px;margin-bottom:2px">' +
      '<span>' +
      label +
      '</span><span>' +
      list.length +
      '</span></div>' +
      (show.length ? show.map(miniChip).join('') : '<div style="color:#456;font-size:10px;padding:4px 0">—</div>') +
      (more > 0 ? '<div style="color:#9ab;font-size:9px">+' + more + ' more</div>' : '') +
      '</div>'
    );
  }

  function lineBoard(enriched) {
    const stats = lineStats(enriched);
    const buckets = ageBuckets(enriched);
    const other = enriched.filter(function (r) {
      return !r.cret || CRET_LINES.indexOf(r.line) === -1;
    });

    let html =
      '<div style="display:grid;grid-template-columns:1.35fr 0.9fr;gap:6px;flex:0 0 auto">' +
      '<div style="background:#1b2330;border:1px solid #2c3a4f;border-radius:6px;padding:4px 6px 2px">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0">' +
      '<span style="font-weight:800;color:#ff9900;font-size:10px">COUNT BY LINE · ODD / EVEN</span>' +
      '<span style="color:#9ab;font-size:9px"><span style="color:#4a9eda">■</span> Odd &nbsp;<span style="color:#ff9900">■</span> Even</span>' +
      '</div>' +
      svgGroupedBars(stats) +
      '</div>' +
      '<div style="background:#1b2330;border:1px solid #2c3a4f;border-radius:6px;padding:4px 4px 0">' +
      '<div style="font-weight:800;color:#ff9900;font-size:10px;padding-left:4px">AGE MIX</div>' +
      svgAgeDonut(buckets, enriched.length) +
      '</div></div>';

    html +=
      '<div style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:5px;flex:1;min-height:0;overflow:hidden">';
    for (let i = 0; i < stats.length; i++) {
      const g = stats[i];
      const hot = g.all.filter(function (r) {
        return r.openMs >= 10 * 6e4;
      }).length;
      html +=
        '<div style="background:#1b2330;border:1px solid ' +
        (hot ? '#a33' : '#2c3a4f') +
        ';border-radius:6px;padding:5px 6px;min-height:0;overflow:hidden;display:flex;flex-direction:column">' +
        '<div style="display:flex;align-items:baseline;gap:6px;margin-bottom:3px">' +
        '<span style="font-weight:800;font-size:12px">L' +
        g.line +
        '</span>' +
        '<span style="color:#9ab;font-size:10px">' +
        g.total +
        ' active</span>' +
        (hot ? '<span style="color:#f66;font-size:10px;margin-left:auto">' + hot + ' hot</span>' : '') +
        '</div>' +
        '<div style="display:flex;gap:6px;min-height:0;flex:1">' +
        sideStack('Odd', g.odd, '#4a9eda') +
        sideStack('Even', g.even, '#ff9900') +
        '</div></div>';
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
    return html;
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
      tip: 'rosterStations:0 means CT never wrote a map. Open Assignments and confirm the Andon roster pill.',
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

    let body =
      '<div style="display:flex;gap:6px;align-items:center;flex:0 0 auto;min-height:0;flex-wrap:nowrap">' +
      '<b style="color:#ff9900;font-size:12px;white-space:nowrap">Andon · Odd/Even</b>' +
      '<span style="color:#9ab;font-size:10px">v' +
      VERSION +
      '</span>' +
      '<span style="font-size:10px;white-space:nowrap">' +
      rows.length +
      ' · ' +
      matched +
      ' matched · ' +
      named +
      ' named</span>' +
      (oldest
        ? '<span style="color:#f90;font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">oldest ' +
          fmtOpen(oldest.openMs).replace(/ (\d+)s/, '') +
          ' ' +
          escHtml(oldest.label) +
          '</span>'
        : '') +
      '<button type="button" id="mem3-andon-copy" style="margin-left:auto;cursor:pointer;background:#000;color:#ff9900;border:1px solid #ff9900;border-radius:3px;padding:1px 6px;font-size:10px">Debug</button>' +
      '<button type="button" id="mem3-andon-share" style="cursor:pointer;background:#000;color:#ff9900;border:1px solid #ff9900;border-radius:3px;padding:1px 6px;font-size:10px">Link</button>' +
      '</div>';

    if (!/\/observer/i.test(location.pathname)) {
      body +=
        '<div style="flex:0 0 auto;background:#665200;padding:3px 6px;font-size:10px">Open AVA <b>Observer</b> for live andons.</div>';
    }
    if (!Object.keys(roster.byCode || {}).length) {
      body +=
        '<div style="flex:0 0 auto;background:#a33;padding:3px 6px;font-size:10px"><b>No CT roster</b> — open <a href="' +
        CT_URL +
        '" target="_blank" style="color:#fff">Assignments</a>.</div>';
    } else if (stale) {
      body +=
        '<div style="flex:0 0 auto;background:#a33;padding:3px 6px;font-size:10px">CT roster stale — keep <a href="' +
        CT_URL +
        '" target="_blank" style="color:#fff">Assignments</a> open.</div>';
    }

    if (!rows.length) {
      body +=
        '<div style="flex:1;display:flex;align-items:center;justify-content:center;color:#9ab;border:1px dashed #345;border-radius:6px">No active andons</div>';
    } else {
      body += '<div style="flex:1;min-height:0;display:flex;flex-direction:column;gap:6px;overflow:hidden">' + lineBoard(enriched) + '</div>';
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
            share.textContent = 'Link';
          }, 1200);
        });
      };
    }

    GM_setValue('avaHeartbeat', now());
  }

  startSilentUpdates();
  setInterval(render, 2000);
  GM_addValueChangeListener('roster', function () {
    render();
  });
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', render);
  } else {
    render();
  }
})();
