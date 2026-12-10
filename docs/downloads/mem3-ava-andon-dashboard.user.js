// ==UserScript==
// @name         MEM3 AVA Andon Dashboard
// @namespace    mem3-andon-tracker
// @version      3.1.0
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-ava-andon-dashboard.user.js
// @description  AVA Observer andon board in the empty layout column, with who/what/when from Control Tower. Keep CT Assignments open. Copy debug included.
// @author       abelrigm
// @match        https://prod-na.ava.robotics.amazon.dev/*
// @match        https://beta.control-tower.meta.amazon.dev/MEM3/*
// @match        https://control-tower.meta.amazon.dev/MEM3/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

/*
  Keep Control Tower → MEM3 → Assignments open in another tab.
  Disable the older "MEM3 AVA Andon ↔ Control Tower Matcher".

  AVA mounts into the empty Observer column:
    #root … div:nth-of-type(3) > div.col  (the col that is only &nbsp;)
*/

(function () {
  'use strict';

  const VERSION = '3.1.0';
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
    const s = String(text || '').trim();
    if (isBlankLogin(s) || s.length < 3 || s.length > 40) return false;
    if (/^\d{6,}$/.test(s)) return true;
    if (/^[a-z][a-z0-9._-]{2,}$/i.test(s) && !/\s/.test(s)) return true;
    return false;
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

  /* ========== CONTROL TOWER: build station → AA map ========== */
  if (!isAVA) {
    function scrapeRoster() {
      const byCode = Object.create(null);
      const links = document.querySelectorAll('a');
      for (let i = 0; i < links.length; i++) {
        const a = links[i];
        const login = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (!looksLikeLogin(login)) continue;

        let el = a.parentElement;
        let picked = null;
        for (let depth = 0; depth < 7 && el; depth++) {
          const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
          if (text.length > 600) {
            el = el.parentElement;
            continue;
          }
          const codes = stationCodes(text);
          if (codes.length >= 1 && codes.length <= 4) {
            picked = { codes: codes, text: text };
            if (/station\s+\d/i.test(text) || codes.length <= 2) break;
          }
          el = el.parentElement;
        }
        if (!picked) continue;

        let name = '';
        const block = a.parentElement;
        if (block) {
          const raw = (block.innerText || '').replace(/\s+/g, ' ').trim();
          const without = raw.replace(login, '').replace(/\s+/g, ' ').trim();
          if (without && without.length < 80 && !/station/i.test(without)) name = without;
        }

        for (let c = 0; c < picked.codes.length; c++) {
          byCode[picked.codes[c]] = {
            login: login,
            name: name,
            station: picked.text.slice(0, 160),
          };
        }
      }

      // Plain "1-09" station labels in table cells next to a login
      document.querySelectorAll('tr').forEach(function (tr) {
        const cells = tr.children;
        if (!cells || cells.length < 2) return;
        let login = '';
        let stationText = '';
        for (let i = 0; i < cells.length; i++) {
          const t = (cells[i].innerText || '').replace(/\s+/g, ' ').trim();
          if (!login && looksLikeLogin(t)) login = t;
          if (!stationText && (stationCodes(t).length || /^station\b/i.test(t))) stationText = t;
        }
        if (!login || !stationText) return;
        const codes = stationCodes(stationText);
        for (let c = 0; c < codes.length; c++) {
          byCode[codes[c]] = { login: login, name: '', station: stationText };
        }
      });

      return byCode;
    }

    function tick() {
      if (!document.body) return;
      const byCode = scrapeRoster();
      if (Object.keys(byCode).length) saveRoster(byCode);

      let pill = document.getElementById('mem3-andon-ct-pill');
      if (!pill) {
        pill = document.createElement('div');
        pill.id = 'mem3-andon-ct-pill';
        pill.style.cssText =
          'position:fixed;bottom:12px;left:12px;z-index:999999;background:#1b2330;color:#eee;' +
          'border:1px solid #ff9900;border-radius:6px;padding:6px 10px;font:12px Arial;max-width:280px';
        document.body.appendChild(pill);
      }
      const n = Object.keys(byCode).length || (loadRoster().stations || 0);
      pill.innerHTML =
        '<b>Andon roster</b> v' +
        VERSION +
        '<br>' +
        n +
        ' station codes → AVA' +
        '<br><button type="button" id="mem3-andon-ct-debug" style="margin-top:4px;cursor:pointer">Copy debug</button>';
      const btn = pill.querySelector('#mem3-andon-ct-debug');
      if (btn) {
        btn.onclick = function () {
          const R = loadRoster();
          const sample = Object.keys(R.byCode || {})
            .slice(0, 25)
            .map(function (k) {
              return k + ' → ' + R.byCode[k].login + ' | ' + (R.byCode[k].station || '');
            });
          const payload = {
            script: 'MEM3 AVA Andon Dashboard',
            version: VERSION,
            side: 'control-tower',
            url: location.href,
            rosterStations: Object.keys(R.byCode || {}).length,
            rosterTs: R.ts ? fmtWhen(R.ts) : null,
            sample: sample,
          };
          copyText(JSON.stringify(payload, null, 2)).then(function () {
            btn.textContent = 'Copied';
            setTimeout(function () {
              btn.textContent = 'Copy debug';
            }, 1200);
          });
        };
      }
    }

    setInterval(tick, 3000);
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
      tip: 'If rosterStations is 0, open CT Assignments in another tab. If keys never match, paste this debug.',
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
      '</div>';

    if (!/\/observer/i.test(location.pathname)) {
      body +=
        '<div style="background:#665200;padding:6px 8px;margin-bottom:6px">Open the AVA <b>Observer</b> page for live andons.</div>';
    }
    if (stale) {
      body +=
        '<div style="background:#a33;padding:6px 8px;margin-bottom:6px">Control Tower roster ' +
        (roster.ts ? 'stale (' + fmtWhen(roster.ts) + ')' : 'not loaded') +
        '. Keep <a href="' +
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

    GM_setValue('avaHeartbeat', now());
  }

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
