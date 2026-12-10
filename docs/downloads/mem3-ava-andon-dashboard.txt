// ==UserScript==
// @name         MEM3 AVA Andon Dashboard
// @namespace    mem3-andon-tracker
// @version      3.2.0
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @description  AVA Observer andon board in the empty layout column, with who/what/when from Control Tower. Keep CT Assignments open. Copy debug included. Checks main for updates like the Productivity Panel.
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

  const VERSION = '3.2.0';
  const SCRIPT_LABEL = 'MEM3 AVA Andon Dashboard';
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

  function loadRoster() {
    const raw = GM_getValue('roster', null);
    if (!raw || typeof raw !== 'object') return { ts: 0, byCode: {}, stations: 0 };
    if (raw.byCode) return raw;
    // Migrate Matcher shape
    const byCode = Object.create(null);
    const data = raw.data || {};
    const keys = Object.keys(data);
    for (let i = 0; i < keys.length; i++) {
      const rec = data[keys[i]];
      if (!rec || isBlankLogin(rec.login)) continue;
      const codes = stationCodes(rec.station || '');
      for (let c = 0; c < codes.length; c++) {
        byCode[codes[c]] = {
          login: String(rec.login).trim(),
          name: String(rec.name || '').replace(/\s*Status\b.*$/i, '').trim(),
          station: String(rec.station || ''),
        };
      }
    }
    return { ts: raw.ts || 0, byCode: byCode, stations: Object.keys(byCode).length };
  }

  function saveRoster(byCode) {
    GM_setValue('roster', {
      ts: now(),
      byCode: byCode,
      stations: Object.keys(byCode).length,
    });
  }

  function lookup(station, roster) {
    const R = roster || loadRoster();
    const key = avaKey(station);
    if (key && R.byCode && R.byCode[key]) return Object.assign({ key: key }, R.byCode[key]);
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

    function addCodes(byCode, login, name, stationText) {
      if (isBlankLogin(login)) return 0;
      const codes = stationCodes(stationText);
      if (!codes.length) return 0;
      const person = {
        login: String(login).trim(),
        name: String(name || '').replace(/\s*Status\b.*$/i, '').trim(),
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

      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const login = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
        const station = stationFromRow(anchor, login);
        const added = addCodes(byCode, login, '', station);
        if (added) withStation++;
        if (sampleRows.length < 12) {
          sampleRows.push({
            login: login,
            station: station.slice(0, 120),
            codes: stationCodes(station),
            hasTr: !!(anchor.closest && anchor.closest('tr')),
          });
        }
      }

      lastScrape = {
        anchors: anchors.length,
        withStation: withStation,
        codes: Object.keys(byCode).length,
        sampleRows: sampleRows,
        path: location.pathname,
        tables: document.querySelectorAll('table').length,
      };
      return byCode;
    }

    // Also harvest assignment JSON if the page loads it
    function walkHarvest(node, byCode, depth) {
      if (!node || typeof node !== 'object' || depth > 10) return;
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
        if (/^(login|alias|userlogin|employeelogin|user)$/i.test(k) && looksLikeLogin(s)) login = s;
        else if (/^(name|fullname|employeename|associatename|displayname)$/i.test(k)) name = s;
        else if (/station|location|workstation/i.test(k) && stationCodes(s).length) station = s;
        else if (/Station\s+\d+\s*[-–]\s*\d+/i.test(s) || /^\d+\s*[-–]\s*\d+$/.test(s)) station = station || s;
      }
      if (login && station) addCodes(byCode, login, name, station);
    }

    function installNetHook() {
      const merge = function (body) {
        try {
          if (typeof body !== 'string' || body.length > 4e6 || !/^\s*[\[{]/.test(body)) return;
          const j = JSON.parse(body);
          const byCode = scrapeRoster();
          walkHarvest(j, byCode, 0);
          if (Object.keys(byCode).length) saveRoster(byCode);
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
      if (Object.keys(byCode).length) saveRoster(byCode);

      const R = loadRoster();
      const n = Object.keys(byCode).length || Object.keys(R.byCode || {}).length;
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
        ' station codes → AVA' +
        '<br><span style="color:#9ab">anchors ' +
        lastScrape.anchors +
        ' · with station ' +
        lastScrape.withStation +
        ' · tables ' +
        lastScrape.tables +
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
              return k + ' → ' + cur.byCode[k].login + ' | ' + (cur.byCode[k].station || '');
            });
          const payload = {
            script: SCRIPT_LABEL,
            version: VERSION,
            side: 'control-tower',
            url: location.href,
            onAssignments: onAssignments,
            scrape: lastScrape,
            rosterStations: Object.keys(cur.byCode || {}).length,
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
    col.style.minHeight = '120px';
    col.style.overflow = 'auto';
    col.style.maxHeight = '70vh';

    root = document.createElement('div');
    root.id = 'mem3-andon-dash';
    root.style.cssText =
      'background:#1b2330;color:#eee;font:12px/1.35 Arial,sans-serif;border:1px solid #ff9900;' +
      'border-radius:6px;padding:8px;box-sizing:border-box;width:100%';
    col.appendChild(root);
    return root;
  }

  function buildDebug(rows, roster) {
    const sampleRoster = Object.keys(roster.byCode || {})
      .slice(0, 30)
      .map(function (k) {
        return { code: k, login: roster.byCode[k].login, station: roster.byCode[k].station };
      });
    const sampleRows = rows.slice(0, 20).map(function (r) {
      const aa = lookup(r.station, roster);
      return {
        station: r.station,
        key: aa.key,
        type: r.type,
        login: aa.login || null,
        raisedAt: fmtWhen(r.raisedAt),
        matched: !!aa.login,
      };
    });
    return {
      script: 'MEM3 AVA Andon Dashboard',
      version: VERSION,
      side: 'ava',
      url: location.href,
      path: location.pathname,
      mountFound: !!mountCol,
      mountSelector: mountCol
        ? '#root > div > div:nth-of-type(2) > div > div > div:nth-of-type(3) > div.col'
        : null,
      andonCount: rows.length,
      rosterStations: Object.keys(roster.byCode || {}).length,
      rosterTs: roster.ts ? fmtWhen(roster.ts) : null,
      rosterAgeSec: roster.ts ? Math.round((now() - roster.ts) / 1000) : null,
      matchedCount: sampleRows.filter(function (r) {
        return r.matched;
      }).length,
      sampleAndons: sampleRows,
      sampleRoster: sampleRoster,
      tip: 'rosterStations:0 means CT never wrote a map. Open Assignments, confirm the Andon roster pill, Copy debug on CT if still 0.',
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
    lastDebug = buildDebug(rows, roster);

    const matched = rows.filter(function (r) {
      return !!lookup(r.station, roster).login;
    }).length;

    let body =
      '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">' +
      '<b style="color:#ff9900">Andons</b>' +
      '<span style="color:#9ab">v' +
      VERSION +
      '</span>' +
      '<span>' +
      rows.length +
      ' active · ' +
      matched +
      ' matched</span>' +
      '<span style="color:#9ab">CT codes: ' +
      Object.keys(roster.byCode || {}).length +
      '</span>' +
      '<button type="button" id="mem3-andon-copy" style="margin-left:auto;cursor:pointer;background:#000;color:#ff9900;border:1px solid #ff9900;border-radius:4px;padding:3px 8px">Copy debug</button>' +
      '<button type="button" id="mem3-andon-share" style="cursor:pointer;background:#000;color:#ff9900;border:1px solid #ff9900;border-radius:4px;padding:3px 8px">Copy install link</button>' +
      '</div>';

    if (!/\/observer/i.test(location.pathname)) {
      body +=
        '<div style="background:#665200;padding:6px 8px;margin-bottom:6px">Open the AVA <b>Observer</b> page for live andons.</div>';
    }
    if (!Object.keys(roster.byCode || {}).length) {
      body +=
        '<div style="background:#a33;padding:6px 8px;margin-bottom:6px"><b>No CT roster yet</b> — that is why Who is UNASSIGNED. ' +
        'Open <a href="' +
        CT_URL +
        '" target="_blank" style="color:#fff">CT Assignments</a> in another tab on this same browser, leave it open, and wait until the orange “Andon roster” pill shows station codes &gt; 0. Then click Copy debug there if it stays at 0.</div>';
    } else if (stale) {
      body +=
        '<div style="background:#a33;padding:6px 8px;margin-bottom:6px">Control Tower roster stale (' +
        fmtWhen(roster.ts) +
        '). Keep <a href="' +
        CT_URL +
        '" target="_blank" style="color:#fff">CT Assignments</a> open.</div>';
    }

    body +=
      '<table style="width:100%;border-collapse:collapse">' +
      '<tr style="background:#2c3a4f;text-align:left">' +
      ['Who', 'What', 'When', 'Station', 'Open']
        .map(function (h) {
          return '<th style="padding:4px">' + h + '</th>';
        })
        .join('') +
      '</tr>';

    if (!rows.length) {
      body += '<tr><td colspan="5" style="padding:8px;color:#9ab">No active andons on screen</td></tr>';
    } else {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const aa = lookup(r.station, roster);
        const openMs = now() - r.raisedAt;
        const hot = openMs >= 15 * 6e4;
        const who = aa.login
          ? '<b>' +
            aa.login +
            '</b>' +
            (aa.name ? '<div style="color:#9ab;font-size:11px">' + aa.name + '</div>' : '')
          : '<span style="color:#f90">UNASSIGNED</span><div style="color:#678;font-size:10px">key ' +
            (aa.key || '?') +
            '</div>';
        body +=
          '<tr style="border-top:1px solid #333;' +
          (hot ? 'background:#7a1010' : openMs >= 5 * 6e4 ? 'background:#6b5a10' : '') +
          '">' +
          '<td style="padding:4px;vertical-align:top">' +
          who +
          '</td>' +
          '<td style="padding:4px;vertical-align:top">' +
          r.type +
          '</td>' +
          '<td style="padding:4px;vertical-align:top;white-space:nowrap">' +
          fmtWhen(r.raisedAt) +
          '</td>' +
          '<td style="padding:4px;vertical-align:top">' +
          r.station +
          '</td>' +
          '<td style="padding:4px;vertical-align:top;white-space:nowrap">' +
          fmtOpen(openMs) +
          '</td></tr>';
      }
    }
    body += '</table>';
    host.innerHTML = body;

    const btn = host.querySelector('#mem3-andon-copy');
    if (btn) {
      btn.onclick = function () {
        lastDebug = buildDebug(rows, loadRoster());
        copyText(JSON.stringify(lastDebug, null, 2)).then(function () {
          btn.textContent = 'Copied';
          setTimeout(function () {
            btn.textContent = 'Copy debug';
          }, 1200);
        }).catch(function () {
          btn.textContent = 'Copy failed';
          setTimeout(function () {
            btn.textContent = 'Copy debug';
          }, 1500);
        });
      };
    }
    const share = host.querySelector('#mem3-andon-share');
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
