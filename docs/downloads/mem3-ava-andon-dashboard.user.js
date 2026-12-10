// ==UserScript==
// @name         MEM3 AVA Andon Dashboard
// @namespace    mem3-andon-tracker
// @version      3.0.0
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @description  AVA Observer dashboard of live andons with who/what/when from Control Tower station assignments. Keep CT Assignments open in another tab.
// @author       abelrigm
// @match        https://prod-na.ava.robotics.amazon.dev/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/*
// @match        https://control-tower.meta.amazon.dev/MEM3/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @run-at       document-start
// ==/UserScript==

/*
  MEM3 AVA Andon Dashboard

  - AVA Observer: live andon dashboard (who / what / when / station / open time).
  - Control Tower Assignments: builds station → associate map and paints badges.
  - Keep both tabs open. Disable the older "MEM3 AVA Andon ↔ Control Tower Matcher".

  Station matching uses L-SS codes (e.g. ws-A-CRET-3-03 ↔ Station 3-03), including
  Customer Returns half-shift labels that list two stations for one login.
*/

(function () {
  'use strict';

  const VERSION = '3.0.0';
  const SCRIPT_LABEL = 'MEM3 AVA Andon Dashboard';
  const TZ = 'America/Chicago';
  const OBSERVER_URL =
    'https://prod-na.ava.robotics.amazon.dev/observer?areas=' +
    [
      '2b4f2901-3992-434f-ae94-ecc7a83b3323',
      '2ee952f1-a935-444e-b929-5166e5d8b2e7',
      '133ba7e8-0c50-4064-acd6-d42657014a2c',
      '14b809e6-8f3b-423b-b4f5-ecf6ed2fba6e',
      'c3d6bf7d-1455-4438-ac6d-bf39ec98d09a',
      '6493b8d3-6064-4e2a-826b-719fe65df9fe',
      '5cb407a0-dd82-438b-922a-584590f15df9',
      'a88e789f-5d08-4ff2-aa8a-ccdcadfdc427',
      '8b597cc6-cb27-446c-8760-c9103f4209a4',
      '4cd6ea87-71f5-4656-b161-4bc83df84aed',
      '8855471b-7c07-490f-8dc4-cd3590811a74',
    ].join('%2C');
  const CT_ASSIGNMENTS_URL = 'https://beta.control-tower.meta.amazon.dev/MEM3/assignments';

  const CFG = {
    retentionDays: 7,
    rosterStaleMin: 15,
    colorTiersMin: [5, 10, 15],
    shifts: [
      { name: 'Days', start: '06:00', end: '18:00' },
      { name: 'Nights', start: '18:00', end: '06:00' },
    ],
    domScrape: true,
    debug: false,
    stationKeys: /^(station|stationid|station_id|stationname|workstation|location|stationlabel)$/i,
    andonKeys: /andon|alarm|alert|fault|issue|event/i,
    typeKeys: /^(type|andontype|reason|category|name|code|alarmtype|description)$/i,
    statusKeys: /^(status|state)$/i,
    raisedKeys: /^(raisedat|createdat|starttime|start|opened|openedat|timestamp|created)$/i,
    resolvedKeys: /^(resolvedat|endtime|end|closedat|cleared|clearedat|resolved)$/i,
    areaKeys: /^(area|areaname|zone|floor|areaid)$/i,
    loginKeys: /^(login|alias|userlogin|employeelogin|user|associate|badge|employeeid)$/i,
    nameKeys: /^(name|fullname|employeename|associatename|displayname)$/i,
    processKeys: /^(process|processpath|function|role|department|path)$/i,
    resolvedStatus: /resolv|clos|clear|done|inactive|ack/i,
  };

  const isAVA = location.host.includes('ava.robotics');
  const now = () => Date.now();
  const strip0 = (x) => String(x).replace(/^0+(?=\d)/, '');
  const pick = (o, re) => {
    for (const k of Object.keys(o)) if (re.test(k) && o[k] != null && typeof o[k] !== 'object') return o[k];
    for (const k of Object.keys(o)) {
      if (re.test(k) && o[k] && typeof o[k] === 'object') {
        const v = o[k].name || o[k].id || o[k].label;
        if (v) return v;
      }
    }
  };
  const toTs = (v) => {
    if (v == null) return null;
    if (typeof v === 'number') return v < 1e12 ? v * 1000 : v;
    const t = Date.parse(v);
    return isNaN(t) ? null : t;
  };
  const walk = (node, fn, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, fn, depth + 1));
    fn(node);
    Object.values(node).forEach((v) => walk(v, fn, depth + 1));
  };
  const parse = (t) => {
    try {
      return JSON.parse(t);
    } catch {
      return null;
    }
  };
  const esc = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
  const download = (text, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    a.download = name;
    a.click();
  };
  const tierOf = (ms) => CFG.colorTiersMin.filter((m) => ms >= m * 6e4).length;
  const isBlankLogin = (login) => {
    const s = String(login || '').trim();
    return !s || /^(none|null|n\/a|-|—|unassigned)$/i.test(s);
  };
  const cleanName = (n) => String(n || '').replace(/\s*Status\b.*$/i, '').trim();

  /** Extract workstation codes like 3-03 / 3-3 from CT or AVA labels. */
  function stationCodes(text) {
    const found = String(text || '').match(/\d+\s*[-–]\s*\d+/g) || [];
    const out = [];
    const seen = Object.create(null);
    for (const raw of found) {
      const m = raw.match(/(\d+)\s*[-–]\s*(\d+)/);
      if (!m) continue;
      const key = `${strip0(m[1])}-${strip0(m[2])}`;
      if (seen[key]) continue;
      seen[key] = true;
      out.push(key);
    }
    return out;
  }

  /** AVA workstation id → L-SS key. Prefer ws-A-AREA-L-SS, then ws-L-SS. */
  function avaStationKey(station) {
    const s = String(station || '').toUpperCase().trim();
    let m = s.match(/^WS-[A-Z0-9]+-([A-Z]+)-(\d+)-(\d+)$/);
    if (m) return { key: `${strip0(m[2])}-${strip0(m[3])}`, area: m[1], line: strip0(m[2]), slot: strip0(m[3]) };
    m = s.match(/^WS-(\d+)-(\d+)$/);
    if (m) return { key: `${strip0(m[1])}-${strip0(m[2])}`, area: '', line: strip0(m[1]), slot: strip0(m[2]) };
    const codes = stationCodes(s);
    if (codes.length === 1) {
      const [line, slot] = codes[0].split('-');
      return { key: codes[0], area: '', line, slot };
    }
    return { key: '', area: '', line: '', slot: '' };
  }

  function lineOf(station) {
    const info = avaStationKey(station);
    if (info.area && info.line) return `${info.area} Line ${info.line}`;
    if (info.line) return `Line ${info.line}`;
    const m = String(station || '').match(/^ws-[A-Za-z0-9]+-([A-Za-z]+)-(\d+)-/i);
    return m ? `${m[1].toUpperCase()} Line ${+m[2]}` : '';
  }

  const PULSE_CSS =
    '@keyframes andonPulse{0%,100%{background:#7a1010}50%{background:#d01f1f}}' +
    ' .andon-red,.andon-red td{animation:andonPulse 1s infinite;color:#fff!important}';

  function enableDrag(el, key) {
    const apply = (p) => {
      if (p) {
        el.style.left = Math.min(p.left, innerWidth - 80) + 'px';
        el.style.top = Math.min(p.top, innerHeight - 30) + 'px';
        el.style.right = 'auto';
      }
    };
    apply(GM_getValue(key, null));
    el.addEventListener('mousedown', (e) => {
      if (!e.target.closest('[data-drag]') || e.target.closest('button,a,input,select')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const mv = (ev) => {
        el.style.left = Math.max(0, Math.min(innerWidth - 80, ev.clientX - dx)) + 'px';
        el.style.top = Math.max(0, Math.min(innerHeight - 30, ev.clientY - dy)) + 'px';
        el.style.right = 'auto';
      };
      const up = () => {
        document.removeEventListener('mousemove', mv);
        document.removeEventListener('mouseup', up);
        const r2 = el.getBoundingClientRect();
        GM_setValue(key, { left: r2.left, top: r2.top });
      };
      document.addEventListener('mousemove', mv);
      document.addEventListener('mouseup', up);
    });
    el.addEventListener('dblclick', (e) => {
      if (!e.target.closest('[data-drag]') || e.target.closest('button,a,input,select')) return;
      GM_setValue(key, null);
      el.style.left = '';
      el.style.top = '60px';
      el.style.right = '10px';
    });
  }
  const HDR = 'cursor:move;user-select:none;';

  /* ===== Network hook (page world → userscript via postMessage) ===== */
  let netCount = 0;
  let hookState = 'pending';
  function pageHook() {
    if (window.__mem3AndonHooked) return;
    window.__mem3AndonHooked = true;
    document.documentElement.setAttribute('data-mem3andon', '1');
    const send = (url, body) => {
      try {
        if (typeof body === 'string' && body.length < 3e6 && /^\s*[\[{]/.test(body)) {
          window.postMessage({ __mem3Andon: 1, url: String(url), body }, '*');
        }
      } catch (e) {}
    };
    const of = window.fetch;
    if (of) {
      window.fetch = function () {
        const a = arguments;
        return of.apply(this, a).then((r) => {
          try {
            r.clone()
              .text()
              .then((t) => send((a[0] && a[0].url) || a[0], t))
              .catch(() => {});
          } catch (e) {}
          return r;
        });
      };
    }
    const oo = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, u) {
      this.addEventListener('load', function () {
        try {
          if (!this.responseType || this.responseType === 'text') send(u, this.responseText);
        } catch (e) {}
      });
      return oo.apply(this, arguments);
    };
    const WS = window.WebSocket;
    if (WS) {
      const P = function (u, p) {
        const ws = p === undefined ? new WS(u) : new WS(u, p);
        ws.addEventListener('message', (e) => {
          if (typeof e.data === 'string') send('WS ' + u, e.data);
        });
        return ws;
      };
      P.prototype = WS.prototype;
      ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach((k) => {
        P[k] = WS[k];
      });
      window.WebSocket = P;
    }
  }
  function hook(onJson) {
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__mem3Andon !== 1) return;
      netCount++;
      const j = parse(d.body);
      if (j) {
        try {
          onJson(j, d.url);
        } catch (err) {
          if (CFG.debug) console.warn('[andon-hook]', err);
        }
      }
    });
    try {
      const s = document.createElement('script');
      s.textContent = `(${pageHook.toString()})();`;
      (document.head || document.documentElement).appendChild(s);
      s.remove();
    } catch (e) {}
    setTimeout(() => {
      hookState = document.documentElement.getAttribute('data-mem3andon') === '1' ? 'OK' : 'BLOCKED';
    }, 1500);
  }

  /* ===== Roster: station code → associate ===== */
  function emptyRoster() {
    return { ts: 0, byCode: {}, stations: 0 };
  }

  function loadRoster() {
    const raw = GM_getValue('roster', null);
    if (!raw || typeof raw !== 'object') return emptyRoster();
    // Migrate old Matcher shape { ts, data: { normKey: {station,login,...} } }
    if (raw.byCode) return raw;
    const byCode = Object.create(null);
    let stations = 0;
    const data = raw.data || {};
    for (const rec of Object.values(data)) {
      if (!rec || isBlankLogin(rec.login)) continue;
      const codes = stationCodes(rec.station || '');
      const person = {
        station: String(rec.station || ''),
        login: String(rec.login),
        name: cleanName(rec.name),
        process: rec.process ? String(rec.process) : '',
      };
      if (!codes.length) continue;
      stations++;
      for (const code of codes) byCode[code] = person;
    }
    return { ts: raw.ts || 0, byCode, stations };
  }

  function saveRoster(byCode, stations) {
    GM_setValue('roster', { ts: now(), byCode, stations });
  }

  function lookupAA(station, roster) {
    const R = roster || loadRoster();
    const { key } = avaStationKey(station);
    if (key && R.byCode[key]) return R.byCode[key];
    return null;
  }

  function indexPerson(byCode, stationLabel, login, name, process) {
    if (isBlankLogin(login)) return 0;
    const codes = stationCodes(stationLabel);
    if (!codes.length) return 0;
    const person = {
      station: String(stationLabel || ''),
      login: String(login).trim(),
      name: cleanName(name),
      process: process ? String(process) : '',
    };
    for (const code of codes) byCode[code] = person;
    return 1;
  }

  /* ========== CONTROL TOWER SIDE ========== */
  if (!isAVA) {
    const byCode = Object.create(null);

    const add = (station, login, name, process) => {
      indexPerson(byCode, station, login, name, process);
    };
    const cellText = (td) => {
      const c = td.cloneNode(true);
      c.querySelectorAll('.ava-badge').forEach((x) => x.remove());
      return c.textContent.trim();
    };
    const headers = (tb) =>
      [...tb.querySelectorAll('thead th, tr:first-child th')].map((h) =>
        h.textContent.trim().toLowerCase().replace(/\s/g, '')
      );

    hook((j, url) => {
      if (CFG.debug) console.log('[CT]', url, j);
      walk(j, (o) => {
        const st = pick(o, CFG.stationKeys);
        const lg = pick(o, CFG.loginKeys);
        if (st && lg) add(st, lg, pick(o, CFG.nameKeys), pick(o, CFG.processKeys));
      });
      saveRoster(byCode, Object.keys(byCode).length);
    });

    const fmtD = (ms) => {
      const s = Math.floor(ms / 1000);
      return `${Math.floor(s / 60)}m ${s % 60}s`;
    };
    const fmtClock = (t) =>
      t ? new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour12: false }) : '';
    const BG = ['#1f4e79', '#6b5a10', '#8a4a0a', ''];
    const activeByStation = () => {
      const L = GM_getValue('andonLog', {});
      const m = {};
      for (const r of Object.values(L)) {
        if (r.resolvedAt) continue;
        const k = avaStationKey(r.station).key || String(r.station);
        (m[k] ||= []).push(r);
      }
      for (const k in m) m[k].sort((a, b) => a.raisedAt - b.raisedAt);
      return { m, heartbeat: GM_getValue('avaHeartbeat', 0) };
    };

    let ctPanel;
    let ctCollapsed = GM_getValue('ctMin', false);

    function paint() {
      if (!document.body) return;
      if (!ctPanel) {
        const css = document.createElement('style');
        css.textContent =
          PULSE_CSS +
          ' .ava-badge{margin-left:6px;padding:1px 6px;border-radius:10px;background:#000;color:#ff9900;font-weight:bold;font-size:11px;white-space:nowrap}';
        document.head.appendChild(css);
        ctPanel = document.createElement('div');
        ctPanel.style =
          'position:fixed;top:60px;right:10px;width:560px;max-height:60vh;overflow:auto;z-index:999999;background:#1b2330;color:#eee;font:12px Arial;border:2px solid #ff9900;border-radius:6px;box-shadow:0 4px 16px #0008';
        document.body.appendChild(ctPanel);
        enableDrag(ctPanel, 'ctPos');
      }

      // Refresh roster from assignment tables
      document.querySelectorAll('table').forEach((tb) => {
        if (ctPanel.contains(tb)) return;
        const hdr = headers(tb);
        const ix = (re) => hdr.findIndex((h) => re.test(h));
        const iS = ix(/station|location/);
        const iL = ix(/login|alias|user|associate/);
        const iN = ix(/name/);
        const iP = ix(/process|path|function|role/);
        if (iS < 0) return;
        tb.querySelectorAll('tbody tr').forEach((tr) => {
          const td = tr.children;
          if (!td[iS]) return;
          const st = cellText(td[iS]);
          if (iL >= 0 && td[iL]) {
            add(st, cellText(td[iL]), iN >= 0 && td[iN] ? cellText(td[iN]) : '', iP >= 0 && td[iP] ? cellText(td[iP]) : '');
          }
        });
      });

      // Assignment cards / non-table rows: require a Station L-SS label and a login link
      document.querySelectorAll('tr, [class*="associate"], [class*="assignment"], [class*="employee"]').forEach((row) => {
        if (ctPanel.contains(row)) return;
        const text = (row.innerText || '').replace(/\s+/g, ' ').trim();
        if (!/station\s+\d+\s*[-–]\s*\d+/i.test(text)) return;
        const loginEl = row.querySelector('a');
        const login = loginEl ? loginEl.textContent.trim() : '';
        if (isBlankLogin(login)) return;
        add(text, login, '', '');
      });

      if (Object.keys(byCode).length) saveRoster(byCode, Object.keys(byCode).length);

      const { m: A, heartbeat } = activeByStation();
      const t = now();
      const roster = { byCode };

      document.querySelectorAll('table').forEach((tb) => {
        if (ctPanel.contains(tb)) return;
        const hdr = headers(tb);
        const ix = (re) => hdr.findIndex((h) => re.test(h));
        const iS = ix(/station|location/);
        if (iS < 0) return;
        tb.querySelectorAll('tbody tr').forEach((tr) => {
          const td = tr.children;
          if (!td[iS]) return;
          const st = cellText(td[iS]);
          td[iS].querySelectorAll('.ava-badge').forEach((x) => x.remove());
          tr.classList.remove('andon-red');
          tr.style.background = '';
          tr.style.color = '';
          const codes = stationCodes(st);
          let list = null;
          for (const c of codes) {
            if (A[c]) {
              list = A[c];
              break;
            }
          }
          if (!list) {
            const k = avaStationKey(st).key;
            if (k) list = A[k];
          }
          if (!list) return;
          const r = list[0];
          const ms = t - r.raisedAt;
          const k = tierOf(ms);
          if (k === 3) tr.classList.add('andon-red');
          else {
            tr.style.background = BG[k];
            tr.style.color = '#fff';
          }
          const b = document.createElement('span');
          b.className = 'ava-badge';
          b.textContent = `${r.type} · ${fmtD(ms)}${list.length > 1 ? ` (+${list.length - 1})` : ''}`;
          td[iS].appendChild(b);
        });
      });

      const all = Object.values(A)
        .flat()
        .sort((a, b) => a.raisedAt - b.raisedAt);
      const stale = !heartbeat || t - heartbeat > 30000;
      ctPanel.innerHTML = `
        <div data-drag style="${HDR}padding:6px 8px;background:#ff9900;color:#000;font-weight:bold;display:flex;align-items:center;gap:6px;position:sticky;top:0" title="Drag to move · double-click to reset">
          AVA Andons → MEM3 (${all.length} active)<span style="flex:1"></span>
          <button id="ava-min" title="${ctCollapsed ? 'Expand' : 'Minimize'}">${ctCollapsed ? '▢' : '—'}</button>
        </div>
        <div style="${ctCollapsed ? 'display:none' : ''}">
        ${
          stale
            ? `<div style="background:#a33;padding:4px 8px">AVA Observer not connected${
                heartbeat ? ' since ' + fmtClock(heartbeat) : ''
              } – keep the Observer page open. <a style="color:#fff" href="${OBSERVER_URL}" target="_blank">Open Observer</a></div>`
            : ''
        }
        <div style="padding:2px 8px;color:#9ab;font-size:11px">v${VERSION} · Station codes mapped: ${
          Object.keys(byCode).length
        }</div>
        <table style="width:100%;border-collapse:collapse">
          <tr style="background:#2c3a4f">${['Andon', 'Station', 'AA Login', 'Name', 'Raised', 'Open']
            .map((h) => `<th style="padding:4px;text-align:left">${h}</th>`)
            .join('')}</tr>
          ${
            all
              .map((r) => {
                const ms = t - r.raisedAt;
                const k = tierOf(ms);
                const aa = lookupAA(r.station, roster) || {};
                return `<tr class="${k === 3 ? 'andon-red' : ''}" style="border-top:1px solid #333;background:${
                  BG[k] || ''
                }">
              <td style="padding:3px">${r.type}</td><td>${r.station}</td><td><b>${
                  aa.login || r.login || 'UNASSIGNED'
                }</b></td><td>${aa.name || r.name || ''}</td><td>${fmtClock(r.raisedAt)}</td><td>${fmtD(
                  ms
                )}</td></tr>`;
              })
              .join('') || '<tr><td colspan="6" style="padding:4px">No active andons</td></tr>'
          }
        </table></div>`;
      ctPanel.style.width = ctCollapsed ? '260px' : '560px';
      ctPanel.querySelector('#ava-min').onclick = () => {
        ctCollapsed = !ctCollapsed;
        GM_setValue('ctMin', ctCollapsed);
        paint();
      };
    }
    setInterval(paint, 2000);
    GM_addValueChangeListener('andonLog', () => paint());
    return;
  }

  /* ========== AVA SIDE ========== */
  let log = GM_getValue('andonLog', {});
  let parsedCount = 0;
  let domCount = 0;
  const persist = () => {
    const cut = now() - CFG.retentionDays * 864e5;
    for (const id in log) if ((log[id].resolvedAt || now()) < cut) delete log[id];
    GM_setValue('andonLog', log);
    dbSync();
  };

  const onObserver = () => location.pathname.startsWith('/observer');

  function upsert(id, st, type, area, raised, resolvedTs, status) {
    const isNew = !log[id];
    const rec =
      log[id] ||
      (log[id] = {
        id,
        station: String(st),
        type: String(type),
        area: String(area || ''),
        raisedAt: raised || now(),
        resolvedAt: null,
      });
    if (isNew) parsedCount++;
    rec.station = String(st);
    if (raised) rec.raisedAt = raised;
    if (resolvedTs || CFG.resolvedStatus.test(status || '')) rec.resolvedAt = rec.resolvedAt || resolvedTs || now();
    else rec.resolvedAt = null;
    rec.lastSeen = now();
    // Snapshot WHO was at the station when the andon was first seen
    if (!rec.raisedLogin) {
      const aa = lookupAA(st);
      if (aa) {
        rec.raisedLogin = aa.login;
        rec.raisedName = aa.name;
        rec.login = aa.login;
        rec.name = aa.name;
        rec.ctProcess = aa.process;
        rec.ctStation = aa.station;
      }
    }
  }

  hook((j, url) => {
    if (CFG.debug) console.log('[AVA]', url, j);
    const urlIsAndon = CFG.andonKeys.test(url);
    let changed = false;
    walk(j, (o) => {
      const st = pick(o, CFG.stationKeys);
      if (!st) return;
      if (!urlIsAndon && !CFG.andonKeys.test(Object.keys(o).join(' ')) && !pick(o, CFG.typeKeys)) return;
      const type = pick(o, CFG.typeKeys) || 'Andon';
      const raised = toTs(pick(o, CFG.raisedKeys));
      const id = String(
        o.id || o.andonId || o.eventId || o.uuid || `${avaStationKey(st).key || st}|${type}|${raised || ''}`
      );
      upsert(id, st, type, pick(o, CFG.areaKeys), raised, toTs(pick(o, CFG.resolvedKeys)), String(pick(o, CFG.statusKeys) || 'active'));
      changed = true;
    });
    if (changed) persist();
  });

  /* ---- Observer DOM scrape (primary) ---- */
  const UNIT_MS = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5 };
  const activeKey = {};
  function scrapeDOM() {
    if (!CFG.domScrape || !onObserver() || !document.body) return;
    const seen = new Set();
    const leafHeaders = [];
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (panel && panel.contains(n.parentElement)) return NodeFilter.FILTER_REJECT;
        const t = n.nodeValue;
        if (t && /^\s*ws-[A-Za-z0-9]+(-[A-Za-z0-9]+)+\s*$/i.test(t)) return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      },
    });
    let node;
    while ((node = tw.nextNode())) leafHeaders.push(node.parentElement);

    for (const h of leafHeaders) {
      if (!h) continue;
      const st = h.textContent.trim();
      let card = h;
      for (let i = 0; i < 6 && card.parentElement; i++) {
        if (/(second|minute|hour|day)\(?s?\)?/i.test(card.innerText) && /process/i.test(card.innerText)) break;
        const up = card.parentElement;
        if ((up.innerText.match(/\bws-[A-Za-z0-9]+-/gi) || []).length > 1) break;
        card = up;
      }
      const text = card.innerText || '';
      const lines = text
        .split('\n')
        .map((x) => x.trim())
        .filter(Boolean);
      const pIdx = lines.findIndex((x) => /^process\s*-/i.test(x));
      const process = pIdx >= 0 ? lines[pIdx].replace(/^process\s*-\s*/i, '') : '';
      const body = (pIdx >= 0 ? lines.slice(0, pIdx) : lines).filter((x) => x !== st);
      const type =
        body
          .filter((x) => !/^\d+$/.test(x) && !/^(second|minute|hour|day)\(s\)$/i.test(x))
          .join(' ')
          .replace(/\d+\s*(second|minute|hour|day)\(s\)/gi, '')
          .replace(/\b(just now|\d+\s*\w+\s+ago)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60) || 'Andon';
      const em = body.join(' ').match(/(\d+)\s*(second|minute|hour|day)/i);
      const est = em ? now() - Number(em[1]) * UNIT_MS[em[2].toLowerCase()] : null;
      const key = `${st}|${type}`;
      let id = activeKey[key];
      if (!id || !log[id] || log[id].resolvedAt) {
        id = `dom|${key}|${est || now()}`;
        activeKey[key] = id;
      }
      if (seen.has(id)) continue;
      seen.add(id);
      const rec = log[id];
      const raised = rec ? Math.min(rec.raisedAt, est || rec.raisedAt) : est;
      upsert(id, st, type, process, raised, null, 'active');
      log[id].process = process;
    }
    for (const id in log) {
      const r = log[id];
      if (id.startsWith('dom|') && !r.resolvedAt && !seen.has(id) && now() - r.lastSeen > 10000) {
        r.resolvedAt = r.lastSeen;
      }
    }
    domCount = seen.size;
    persist();
  }

  setInterval(() => {
    scrapeDOM();
    for (const id in log) {
      const r = log[id];
      if (!r.resolvedAt && now() - (r.lastSeen || 0) > 60000) r.resolvedAt = r.lastSeen;
    }
    // Live AA for open andons; keep raisedLogin snapshot for history
    const R = loadRoster();
    for (const r of Object.values(log)) {
      if (r.resolvedAt) continue;
      const aa = lookupAA(r.station, R);
      if (aa) {
        if (!r.raisedLogin) {
          r.raisedLogin = aa.login;
          r.raisedName = aa.name;
        }
        r.login = aa.login;
        r.name = aa.name;
        r.ctProcess = aa.process;
        r.ctStation = aa.station;
      }
    }
    GM_setValue('avaHeartbeat', now());
    persist();
    render();
  }, 5000);

  /* ===== HELPERS / DASHBOARD DATA ===== */
  const fmtT = (t) =>
    t
      ? new Date(t).toLocaleString('en-US', {
          timeZone: TZ,
          hour12: false,
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : '';
  const fmtClock = (t) =>
    t ? new Date(t).toLocaleTimeString('en-US', { timeZone: TZ, hour12: false }) : '';
  const dur = (ms) => {
    const s = Math.floor(ms / 1000);
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ${s % 60}s`;
  };
  const m1 = (ms) => (ms / 6e4).toFixed(1) + 'm';
  const mins = (ms) => (ms / 6e4).toFixed(1);

  function enrich(r) {
    const R = loadRoster();
    const aa = lookupAA(r.station, R) || {};
    const live = !r.resolvedAt;
    const login = (live ? aa.login || r.login : r.raisedLogin || r.login || aa.login) || '';
    const name = (live ? aa.name || r.name : r.raisedName || r.name || aa.name) || '';
    const process = r.process || aa.process || r.ctProcess || '';
    return {
      ...r,
      login: login || '—',
      name,
      process,
      line: lineOf(r.station),
      stationKey: avaStationKey(r.station).key,
      dur: (r.resolvedAt || now()) - r.raisedAt,
      matched: !!(login && login !== '—'),
    };
  }

  function rows(v) {
    return Object.values(log)
      .filter((r) => (v === 'active' ? !r.resolvedAt : true))
      .map(enrich)
      .sort((a, b) => b.raisedAt - a.raisedAt);
  }

  function byAssociate(list) {
    const g = Object.create(null);
    for (const r of list) {
      const k = r.login && r.login !== '—' ? r.login : 'UNASSIGNED';
      (g[k] ||= { login: k, name: r.name || '', items: [] }).items.push(r);
      if (r.name) g[k].name = r.name;
    }
    return Object.values(g)
      .map((x) => ({
        ...x,
        active: x.items.filter((i) => !i.resolvedAt).length,
        oldest: Math.min(...x.items.map((i) => i.raisedAt)),
      }))
      .sort((a, b) => b.active - a.active || a.oldest - b.oldest);
  }

  const toMin = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  function shiftWindow() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: TZ,
      hour: 'numeric',
      minute: 'numeric',
      hour12: false,
    }).formatToParts(new Date());
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    const cur = get('hour') * 60 + get('minute');
    for (const s of CFG.shifts) {
      const st = toMin(s.start);
      const en = toMin(s.end);
      const overnight = en <= st;
      const inShift = overnight ? cur >= st || cur < en : cur >= st && cur < en;
      if (!inShift) continue;
      const minsFromStart = overnight && cur < en ? cur + 1440 - st : cur - st;
      const startMs = Date.now() - minsFromStart * 6e4;
      const lenMin = overnight ? en + 1440 - st : en - st;
      return { name: s.name, start: startMs, end: startMs + lenMin * 6e4 };
    }
    return { name: 'Last 12h', start: now() - 432e5, end: now() };
  }
  function summarize() {
    const w = shiftWindow();
    const recs = rows('all').filter((r) => r.raisedAt >= w.start && r.raisedAt < w.end);
    const group = (keyFn) => {
      const g = {};
      recs.forEach((r) => {
        const k = keyFn(r);
        const x = g[k] || (g[k] = { key: k, count: 0, active: 0, total: 0, max: 0 });
        x.count++;
        if (!r.resolvedAt) x.active++;
        x.total += r.dur;
        x.max = Math.max(x.max, r.dur);
      });
      return Object.values(g)
        .map((x) => ({ ...x, avg: x.total / x.count }))
        .sort((a, b) => b.count - a.count || b.total - a.total);
    };
    return {
      w,
      total: recs.length,
      matched: recs.filter((r) => r.matched).length,
      byType: group((r) => r.type),
      byStation: group((r) => r.station),
      byLogin: group((r) => r.login),
    };
  }

  /* ===== UI ===== */
  let forceRender = false;
  let panel;
  let view = GM_getValue('avaView', 'active');
  let collapsed = GM_getValue('avaMin', false);
  let filterQ = '';

  function build() {
    const css = document.createElement('style');
    css.textContent =
      PULSE_CSS +
      ' #mem3-andon button{cursor:pointer;background:#2c3a4f;color:#eee;border:1px solid #456;border-radius:3px;padding:2px 8px}' +
      ' #mem3-andon button.on{background:#000;color:#ff9900;border-color:#ff9900}' +
      ' #mem3-andon input{background:#0f1620;color:#eee;border:1px solid #456;padding:3px 6px;border-radius:3px}';
    document.head.appendChild(css);
    panel = document.createElement('div');
    panel.id = 'mem3-andon';
    panel.style =
      'position:fixed;top:60px;right:10px;width:820px;max-height:75vh;overflow:auto;z-index:999999;background:#1b2330;color:#eee;font:12px Arial;border:2px solid #ff9900;border-radius:6px;box-shadow:0 4px 16px #0008';
    document.body.appendChild(panel);
    enableDrag(panel, 'avaPos');
  }

  function andonTable(data) {
    const q = filterQ.trim().toLowerCase();
    const filtered = q
      ? data.filter((r) =>
          [r.type, r.station, r.login, r.name, r.process, r.line].join(' ').toLowerCase().includes(q)
        )
      : data;
    return `<table style="width:100%;border-collapse:collapse">
      <tr style="background:#2c3a4f">${['Who', 'What', 'When', 'Station', 'Line', 'Process', 'Open', 'Status']
        .map((h) => `<th style="padding:4px;text-align:left">${h}</th>`)
        .join('')}</tr>
      ${
        filtered
          .map((r) => {
            const t = r.resolvedAt ? 0 : tierOf(r.dur);
            const who = r.matched
              ? `<b>${r.login}</b>${r.name ? `<div style="color:#9ab;font-size:11px">${r.name}</div>` : ''}`
              : `<span style="color:#f90">UNASSIGNED</span>`;
            return `<tr class="${t === 3 ? 'andon-red' : ''}" style="border-top:1px solid #333;${
              t === 1 ? 'background:#6b5a10' : t === 2 ? 'background:#8a4a0a' : ''
            }">
        <td style="padding:3px">${who}</td>
        <td>${r.type}</td>
        <td>${fmtT(r.raisedAt)}</td>
        <td>${r.station}</td>
        <td>${r.line}</td>
        <td>${r.process}</td>
        <td>${dur(r.dur)}</td>
        <td>${
          r.resolvedAt ? `<span style="color:#8c8">${fmtT(r.resolvedAt)}</span>` : '<span style="color:#f66">ACTIVE</span>'
        }</td></tr>`;
          })
          .join('') || `<tr><td colspan="8" style="padding:8px">No andons${q ? ' match this filter' : ''}</td></tr>`
      }
    </table>`;
  }

  function associateHTML() {
    const list = byAssociate(rows('active'));
    if (!list.length) return '<div style="padding:8px">No active andons</div>';
    return list
      .map((g) => {
        const oldest = now() - g.oldest;
        return `<div style="border-top:1px solid #333;padding:8px">
          <div style="display:flex;gap:10px;align-items:baseline">
            <b style="font-size:14px">${g.login}</b>
            <span style="color:#9ab">${g.name || ''}</span>
            <span style="margin-left:auto">${g.active} active · oldest ${dur(oldest)}</span>
          </div>
          <table style="width:100%;border-collapse:collapse;margin-top:4px">
            ${g.items
              .map((r) => {
                const t = tierOf(r.dur);
                return `<tr class="${t === 3 ? 'andon-red' : ''}" style="${
                  t === 1 ? 'background:#6b5a10' : t === 2 ? 'background:#8a4a0a' : ''
                }">
                <td style="padding:3px;width:28%">${r.type}</td>
                <td style="width:22%">${r.station}</td>
                <td style="width:20%">${fmtClock(r.raisedAt)}</td>
                <td>${dur(r.dur)}</td></tr>`;
              })
              .join('')}
          </table>
        </div>`;
      })
      .join('');
  }

  function summaryHTML() {
    const s = summarize();
    const th = (h) => `<th style="padding:4px;text-align:left">${h}</th>`;
    const tbl = (title, cols, list, cells) => `
      <div style="padding:6px 8px;font-weight:bold;color:#ff9900">${title}</div>
      <table style="width:100%;border-collapse:collapse">
        <tr style="background:#2c3a4f">${cols.map(th).join('')}</tr>
        ${
          list
            .map(
              (x) =>
                `<tr style="border-top:1px solid #333">${cells(x)
                  .map((c) => `<td style="padding:3px">${c}</td>`)
                  .join('')}</tr>`
            )
            .join('') || `<tr><td style="padding:4px" colspan="${cols.length}">No andons this shift</td></tr>`
        }
      </table>`;
    return `
      <div style="padding:6px 8px;background:#243246"><b>${s.w.name} shift</b> ${fmtT(s.w.start)} → ${fmtT(
      s.w.end
    )} &nbsp;|&nbsp; <b>${s.total}</b> andons &nbsp;|&nbsp; <b>${s.matched}</b> with AA match</div>
      ${tbl('By Associate', ['Login', 'Count', 'Active', 'Avg', 'Max'], s.byLogin, (x) => [
        x.key,
        x.count,
        x.active,
        m1(x.avg),
        m1(x.max),
      ])}
      ${tbl('By Andon Type', ['Andon', 'Count', 'Active', 'Avg', 'Max', 'Total'], s.byType, (x) => [
        x.key,
        x.count,
        x.active,
        m1(x.avg),
        m1(x.max),
        m1(x.total),
      ])}
      ${tbl('By Station', ['Station', 'Count', 'Active', 'Avg', 'Max', 'Total'], s.byStation, (x) => [
        x.key,
        x.count,
        x.active,
        m1(x.avg),
        m1(x.max),
        m1(x.total),
      ])}`;
  }

  function render() {
    if (!document.body) return;
    if (!panel) build();
    if (view === 'db' && !forceRender && panel.querySelector('#dbwrap')) return;
    forceRender = false;
    const top = panel.scrollTop;
    const rs = loadRoster();
    const stale = now() - rs.ts > CFG.rosterStaleMin * 6e4;
    const active = rows('active');
    const matchedN = active.filter((r) => r.matched).length;
    const data = view === 'history' ? rows('all') : view === 'active' ? active : [];
    const label =
      view === 'summary'
        ? 'Shift Summary'
        : view === 'who'
          ? `${active.length} active`
          : view === 'db'
            ? 'Database'
            : String(data.length);

    panel.innerHTML = `
      <div data-drag style="${HDR}padding:6px 8px;background:#ff9900;color:#000;font-weight:bold;display:flex;gap:6px;align-items:center;flex-wrap:wrap;position:sticky;top:0;z-index:2" title="Drag to move · double-click to reset">
        MEM3 Andon Dashboard v${VERSION}${collapsed ? ` · ${active.length} active` : ` · ${label}`}
        <span style="flex:1"></span>
        ${
          collapsed
            ? ''
            : ['active:Active', 'who:By AA', 'history:History', 'summary:Summary', 'db:Database']
                .map((s) => {
                  const [v, t] = s.split(':');
                  return `<button data-v="${v}" class="${view === v ? 'on' : ''}">${t}</button>`;
                })
                .join('') + '<button data-a="csv">CSV</button><button data-a="clear">Clear</button>'
        }
        <button data-a="min" title="${collapsed ? 'Expand' : 'Minimize'}">${collapsed ? '▢' : '—'}</button>
      </div>
      <div style="${collapsed ? 'display:none' : ''}">
      <div style="padding:4px 8px;color:#9ab;font-size:11px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <span>Hook: ${hookState}</span>
        <span>Net: ${netCount}</span>
        <span>On-screen: ${domCount}</span>
        <span>CT codes: ${Object.keys(rs.byCode || {}).length}</span>
        <span>Matched: ${matchedN}/${active.length}</span>
        ${
          view === 'active' || view === 'history'
            ? `<input id="andon-filter" placeholder="Filter who / what / station…" value="${filterQ.replace(
                /"/g,
                '&quot;'
              )}" style="margin-left:auto;width:220px">`
            : '<span style="margin-left:auto"></span>'
        }
      </div>
      ${
        !onObserver()
          ? `<div style="background:#665200;padding:6px 8px">Open the AVA <b>Observer</b> page for live andons.
             <a style="color:#fff" href="${OBSERVER_URL}" target="_blank">Open MEM3 Observer</a></div>`
          : ''
      }
      ${
        stale
          ? `<div style="background:#a33;padding:6px 8px">Control Tower roster ${
              rs.ts ? 'is stale (' + fmtT(rs.ts) + ')' : 'not loaded'
            } – keep <a style="color:#fff" href="${CT_ASSIGNMENTS_URL}" target="_blank">CT Assignments</a> open in another tab.</div>`
          : ''
      }
      <div>${
        view === 'summary'
          ? summaryHTML()
          : view === 'who'
            ? associateHTML()
            : view === 'db'
              ? dbHTML()
              : andonTable(data)
      }</div></div>`;
    panel.style.width = collapsed ? '300px' : '820px';
    panel.scrollTop = top;

    panel.querySelectorAll('[data-v]').forEach((b) => {
      b.onclick = () => {
        view = b.dataset.v;
        GM_setValue('avaView', view);
        forceRender = true;
        render();
      };
    });
    const filt = panel.querySelector('#andon-filter');
    if (filt) {
      filt.oninput = () => {
        filterQ = filt.value;
      };
      filt.onkeydown = (e) => {
        if (e.key === 'Enter') {
          forceRender = true;
          render();
        }
      };
    }
    if (view === 'db' && !collapsed) dbWire();
    const cb = panel.querySelector('[data-a=csv]');
    if (cb) cb.onclick = exportCSV;
    const clr = panel.querySelector('[data-a=clear]');
    if (clr)
      clr.onclick = () => {
        if (confirm('Clear andon history?')) {
          log = {};
          persist();
          render();
        }
      };
    panel.querySelector('[data-a=min]').onclick = () => {
      collapsed = !collapsed;
      GM_setValue('avaMin', collapsed);
      forceRender = true;
      render();
    };
  }

  /* ===== CSV ===== */
  const today = () => new Date().toISOString().slice(0, 10);
  function exportCSV() {
    if (view === 'db') return dbExportCSV();
    if (view === 'summary') return exportSummaryCSV();
    const head = ['Who (Login)', 'Name', 'What (Andon)', 'When (Raised CT)', 'Station', 'Line', 'Process', 'Resolved (CT)', 'Duration (min)', 'Status'];
    const src = view === 'who' ? rows('active') : view === 'history' ? rows('all') : rows('active');
    const lines = [
      head,
      ...src.map((r) => [
        r.login,
        r.name,
        r.type,
        fmtT(r.raisedAt),
        r.station,
        r.line,
        r.process,
        fmtT(r.resolvedAt),
        mins(r.dur),
        r.resolvedAt ? 'Resolved' : 'Active',
      ]),
    ];
    download(lines.map((r) => r.map(esc).join(',')).join('\n'), `MEM3_andons_${today()}.csv`);
  }
  function exportSummaryCSV() {
    const s = summarize();
    const lines = [
      [`${s.w.name} shift`, fmtT(s.w.start), fmtT(s.w.end), `Total ${s.total}`, `Matched ${s.matched}`],
      [],
      ['BY ASSOCIATE'],
      ['Login', 'Count', 'Active', 'Avg (min)', 'Max (min)'],
      ...s.byLogin.map((x) => [x.key, x.count, x.active, mins(x.avg), mins(x.max)]),
      [],
      ['BY ANDON TYPE'],
      ['Andon', 'Count', 'Active', 'Avg (min)', 'Max (min)', 'Total (min)'],
      ...s.byType.map((x) => [x.key, x.count, x.active, mins(x.avg), mins(x.max), mins(x.total)]),
      [],
      ['BY STATION'],
      ['Station', 'Count', 'Active', 'Avg (min)', 'Max (min)', 'Total (min)'],
      ...s.byStation.map((x) => [x.key, x.count, x.active, mins(x.avg), mins(x.max), mins(x.total)]),
    ];
    download(
      lines.map((r) => r.map(esc).join(',')).join('\n'),
      `MEM3_andon_shift_summary_${s.w.name}_${today()}.csv`
    );
  }

  /* ===== IndexedDB permanent history ===== */
  let dbP = null;
  const dbSig = {};
  function db() {
    if (!dbP) {
      dbP = new Promise((res, rej) => {
        const rq = indexedDB.open('MEM3AndonDB', 1);
        rq.onupgradeneeded = () => {
          const s = rq.result.createObjectStore('andons', { keyPath: 'id' });
          ['raisedAt', 'login', 'type', 'line', 'station'].forEach((k) => s.createIndex(k, k));
        };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
      });
    }
    return dbP;
  }
  const toRow = (r) => {
    const e = enrich(r);
    return {
      id: r.id,
      site: 'MEM3',
      raisedAt: r.raisedAt,
      resolvedAt: r.resolvedAt || null,
      durationMin: +(((r.resolvedAt || now()) - r.raisedAt) / 6e4).toFixed(2),
      status: r.resolvedAt ? 'Resolved' : 'Active',
      login: e.login === '—' ? '' : e.login,
      name: e.name || '',
      type: r.type,
      line: e.line,
      station: r.station,
      ctStation: r.ctStation || '',
      process: e.process || '',
    };
  };
  async function dbSync() {
    try {
      const changed = Object.values(log).filter((r) => {
        const k = `${r.raisedAt}|${r.resolvedAt}|${r.login}|${r.type}`;
        if (dbSig[r.id] === k) return false;
        dbSig[r.id] = k;
        return true;
      });
      if (!changed.length) return;
      const st = (await db()).transaction('andons', 'readwrite').objectStore('andons');
      changed.forEach((r) => st.put(toRow(r)));
    } catch (e) {
      console.warn('[MEM3 DB]', e);
    }
  }
  async function dbQuery(from, to, q) {
    const d = await db();
    return new Promise((res, rej) => {
      const rq = d.transaction('andons').objectStore('andons').index('raisedAt').getAll(IDBKeyRange.bound(from, to));
      rq.onsuccess = () => {
        const ql = (q || '').toLowerCase().trim();
        res(
          rq.result
            .filter(
              (r) =>
                !ql ||
                [r.login, r.name, r.type, r.line, r.station, r.process].join(' ').toLowerCase().includes(ql)
            )
            .sort((a, b) => b.raisedAt - a.raisedAt)
        );
      };
      rq.onerror = () => rej(rq.error);
    });
  }
  async function dbAll() {
    const d = await db();
    return new Promise((res) => {
      const rq = d.transaction('andons').objectStore('andons').getAll();
      rq.onsuccess = () => res(rq.result);
    });
  }
  const ymd = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const dbF = { from: ymd(now() - 6 * 864e5), to: ymd(now()), q: '' };
  let dbLast = [];
  function dbHTML() {
    return `<div id="dbwrap">
      <div style="padding:6px 8px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;background:#243246">
        From <input id="dbfrom" type="date" value="${dbF.from}">
        To <input id="dbto" type="date" value="${dbF.to}">
        <input id="dbq" placeholder="Search login, andon, line, station…" value="${dbF.q}" style="width:210px">
        <button id="dbgo">Search</button>
        <button id="dbcsv">Export CSV</button>
        <button id="dbbak">Backup</button>
        <button id="dbimp">Restore</button>
      </div>
      <div id="dbstat" style="padding:4px 8px;color:#9ab;font-size:11px">Loading…</div>
      <div id="dbres"></div></div>`;
  }
  async function dbRun() {
    const el = panel.querySelector('#dbres');
    const stat = panel.querySelector('#dbstat');
    if (!el) return;
    dbF.from = panel.querySelector('#dbfrom').value;
    dbF.to = panel.querySelector('#dbto').value;
    dbF.q = panel.querySelector('#dbq').value;
    const from = new Date(dbF.from + 'T00:00:00').getTime();
    const to = new Date(dbF.to + 'T23:59:59.999').getTime();
    try {
      await dbSync();
      dbLast = await dbQuery(from, to, dbF.q);
      const res = dbLast.filter((r) => r.resolvedAt);
      const avg = res.length ? res.reduce((a, r) => a + r.durationMin, 0) / res.length : 0;
      stat.textContent = `${dbLast.length} andons | ${dbLast.length - res.length} active | avg resolve ${avg.toFixed(
        1
      )} min${dbLast.length > 500 ? ' | showing newest 500' : ''}`;
      el.innerHTML = `<table style="width:100%;border-collapse:collapse">
        <tr style="background:#2c3a4f">${['Who', 'What', 'When', 'Resolved', 'Open', 'Line', 'Station', 'Process']
          .map((h) => `<th style="padding:4px;text-align:left">${h}</th>`)
          .join('')}</tr>
        ${
          dbLast
            .slice(0, 500)
            .map(
              (r) => `<tr style="border-top:1px solid #333"><td style="padding:3px"><b>${
                r.login || '—'
              }</b>${r.name ? `<div style="color:#9ab;font-size:11px">${r.name}</div>` : ''}</td><td>${
                r.type
              }</td><td>${fmtT(r.raisedAt)}</td><td>${
                r.resolvedAt ? fmtT(r.resolvedAt) : '<span style="color:#f66">ACTIVE</span>'
              }</td><td>${dur((r.resolvedAt || now()) - r.raisedAt)}</td><td>${r.line}</td><td>${
                r.station
              }</td><td>${r.process}</td></tr>`
            )
            .join('') || '<tr><td colspan="8" style="padding:4px">No andons in this range</td></tr>'
        }</table>`;
    } catch (e) {
      stat.textContent = 'Database error: ' + e;
    }
  }
  function dbExportCSV() {
    const head = [
      'Site',
      'Who (Login)',
      'Name',
      'What',
      'When (CT)',
      'Resolved (CT)',
      'Active (min)',
      'Status',
      'Line',
      'Station',
      'CT Station',
      'Process',
      'Record ID',
    ];
    const lines = [
      head,
      ...dbLast.map((r) => [
        r.site,
        r.login,
        r.name,
        r.type,
        fmtT(r.raisedAt),
        fmtT(r.resolvedAt),
        mins((r.resolvedAt || now()) - r.raisedAt),
        r.resolvedAt ? 'Resolved' : 'Active',
        r.line,
        r.station,
        r.ctStation,
        r.process,
        r.id,
      ]),
    ];
    download(lines.map((r) => r.map(esc).join(',')).join('\n'), `MEM3_andon_DB_${dbF.from}_to_${dbF.to}.csv`);
  }
  async function dbBackup() {
    download(JSON.stringify(await dbAll()), `MEM3_andon_DB_backup_${today()}.json`);
  }
  function dbRestore() {
    const f = document.createElement('input');
    f.type = 'file';
    f.accept = '.json';
    f.onchange = async () => {
      try {
        const rowsIn = JSON.parse(await f.files[0].text());
        const st = (await db()).transaction('andons', 'readwrite').objectStore('andons');
        rowsIn.forEach((r) => r && r.id && st.put(r));
        alert(`Restored ${rowsIn.length} andon records`);
        dbRun();
      } catch (e) {
        alert('Restore failed: ' + e);
      }
    };
    f.click();
  }
  function dbWire() {
    panel.querySelector('#dbgo').onclick = dbRun;
    panel.querySelector('#dbq').onkeydown = (e) => {
      if (e.key === 'Enter') dbRun();
    };
    panel.querySelector('#dbcsv').onclick = dbExportCSV;
    panel.querySelector('#dbbak').onclick = dbBackup;
    panel.querySelector('#dbimp').onclick = dbRestore;
    dbRun();
  }

  GM_addValueChangeListener('roster', () => {
    forceRender = true;
    render();
  });

  // First paint once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => render());
  } else {
    setTimeout(render, 0);
  }
})();
