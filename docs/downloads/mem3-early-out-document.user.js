// ==UserScript==
// @name         Early Out Document
// @namespace    https://mem3.amazon.local/
// @version      1.0.0
// @description  Shows the shared early-out document, the list the team has saved, and refreshes it live.
// @author       abelrigm
// @match        https://beta.control-tower.meta.amazon.dev/*
// @match        https://control-tower.meta.amazon.dev/*
// @connect      extendsclass.com
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-early-out-document.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/mem3-early-out-document.user.js
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    const SCRIPT_VERSION = '1.0.0';
    const SHARE_URL = 'https://extendsclass.com/api/json-storage/bin/edfeccc';
    const POLL_MS = 20000;
    const BUTTON_ID = 'mem3-early-out-document-button';
    const PANEL_ID = 'mem3-early-out-document';

    let last = {
        ok: false,
        error: '',
        status: 0,
        rev: null,
        doc: null,
        at: 0,
        bytes: 0
    };
    let reading = false;

    function pad(n) {
        return n < 10 ? '0' + n : String(n);
    }

    function shiftId(date) {
        const hour = date.getHours();
        const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        if (hour < 6) start.setDate(start.getDate() - 1);
        const name = (hour >= 6 && hour < 18) ? 'days' : 'nights';
        return start.getFullYear() + '-' + pad(start.getMonth() + 1) + '-' + pad(start.getDate()) + '-' + name;
    }

    function onAssignments() {
        const path = String((location && location.pathname) || '').toLowerCase();
        const href = String((location && location.href) || '').toLowerCase();
        return path.indexOf('/assignments') !== -1 || href.indexOf('/assignments') !== -1;
    }

    function rowsFromDocument(doc, now) {
        const current = shiftId(now || new Date());
        const shifts = (doc && doc.shifts) || {};
        const ids = Object.keys(shifts).sort(function (a, b) {
            if (a === current) return -1;
            if (b === current) return 1;
            return a < b ? 1 : (a > b ? -1 : 0);
        });
        const out = [];
        for (let n = 0; n < ids.length; n++) {
            const id = ids[n];
            const list = shifts[id] || [];
            for (let i = 0; i < list.length; i++) {
                const row = list[i];
                if (!row || !row.login) continue;
                if (row.status !== 'said' && row.status !== 'stuck') continue;
                out.push({
                    shiftId: id,
                    current: id === current,
                    login: row.login,
                    said: row.said || '',
                    status: row.status,
                    station: row.station || '',
                    markedAt: row.markedAt || '',
                    markedBy: row.markedBy || ''
                });
            }
        }
        return out;
    }

    function documentSummary(doc, now) {
        const current = shiftId(now || new Date());
        const shifts = (doc && doc.shifts) || {};
        const summary = {};
        const ids = Object.keys(shifts);
        for (let n = 0; n < ids.length; n++) {
            const list = shifts[ids[n]] || [];
            let open = 0;
            for (let i = 0; i < list.length; i++) {
                const row = list[i];
                if (row && (row.status === 'said' || row.status === 'stuck')) open += 1;
            }
            summary[ids[n]] = { rows: list.length, open: open };
        }
        return { rev: doc && doc.rev ? doc.rev : 0, currentShift: current, shifts: summary };
    }

    function parseBody(text) {
        const raw = String(text || '').replace(/^\uFEFF/, '');
        const start = raw.indexOf('{');
        if (start < 0) throw new Error('shared document');
        let depth = 0;
        let inStr = false;
        let esc = false;
        for (let i = start; i < raw.length; i++) {
            const ch = raw.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') inStr = true;
            else if (ch === '{') depth += 1;
            else if (ch === '}') {
                depth -= 1;
                if (depth === 0) return JSON.parse(raw.slice(start, i + 1));
            }
        }
        throw new Error('shared document');
    }

    function readDocument() {
        if (reading || typeof GM_xmlhttpRequest !== 'function') return;
        reading = true;
        GM_xmlhttpRequest({
            method: 'GET',
            url: SHARE_URL + '?t=' + Date.now(),
            headers: {
                Accept: 'application/json',
                'Cache-Control': 'no-cache',
                Pragma: 'no-cache'
            },
            timeout: 20000,
            onload: function (res) {
                reading = false;
                const status = res && res.status;
                if (!status || status < 200 || status >= 300) {
                    last.ok = false;
                    last.status = status || 0;
                    last.error = 'The shared document did not load.';
                    last.at = Date.now();
                    paint();
                    return;
                }
                try {
                    const doc = parseBody(res.responseText || '');
                    last.ok = true;
                    last.error = '';
                    last.status = status;
                    last.doc = doc;
                    last.rev = doc && doc.rev ? doc.rev : 0;
                    last.bytes = String(res.responseText || '').length;
                    last.at = Date.now();
                } catch (e) {
                    last.ok = false;
                    last.error = 'The shared document did not load.';
                    last.at = Date.now();
                }
                paint();
            },
            onerror: function () {
                reading = false;
                last.ok = false;
                last.error = 'The shared document did not load.';
                last.at = Date.now();
                paint();
            },
            ontimeout: function () {
                reading = false;
                last.ok = false;
                last.error = 'The shared document timed out.';
                last.at = Date.now();
                paint();
            }
        });
    }

    function debugPayload() {
        const now = new Date();
        return {
            script: 'Early Out Document',
            version: SCRIPT_VERSION,
            at: now.toISOString(),
            loaded: last.ok,
            error: last.error,
            httpStatus: last.status,
            rev: last.rev,
            bytes: last.bytes,
            readAt: last.at ? new Date(last.at).toISOString() : '',
            summary: documentSummary(last.doc, now),
            open: rowsFromDocument(last.doc, now)
        };
    }

    function copyDebug(button) {
        const text = JSON.stringify(debugPayload(), null, 2);
        const done = function (ok) {
            button.textContent = ok ? 'Copied' : 'Copy failed';
            setTimeout(function () { button.textContent = 'Copy debug'; }, 1200);
        };
        if (typeof GM_setClipboard === 'function') {
            try {
                GM_setClipboard(text);
                done(true);
                return;
            } catch (e) { /* the page clipboard is the fallback */ }
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
            return;
        }
        done(false);
    }

    function statusText() {
        if (!last.at) return 'Loading the shared document.';
        const when = new Date(last.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        if (!last.ok) return (last.error || 'The shared document did not load.') + ' Last try ' + when + '.';
        const rows = rowsFromDocument(last.doc, new Date());
        let here = 0;
        for (let i = 0; i < rows.length; i++) if (rows[i].current) here += 1;
        return 'Rev ' + (last.rev || 0) + '. ' + here + ' on this shift. ' + rows.length + ' open in the document. Read at ' + when + '.';
    }

    function paint() {
        const button = document.getElementById(BUTTON_ID);
        if (button) {
            const rows = rowsFromDocument(last.doc, new Date());
            let here = 0;
            for (let i = 0; i < rows.length; i++) if (rows[i].current) here += 1;
            button.textContent = last.ok ? ('Early out document ' + here) : 'Early out document';
        }
        const panel = document.getElementById(PANEL_ID);
        if (!panel) return;
        const status = panel.querySelector('[data-document-status]');
        if (status) status.textContent = statusText();
        const list = panel.querySelector('[data-document-list]');
        if (!list) return;
        while (list.firstChild) list.removeChild(list.firstChild);
        const rows = rowsFromDocument(last.doc, new Date());
        if (!rows.length) {
            const empty = document.createElement('div');
            empty.textContent = last.ok ? 'Nobody is on the shared document.' : 'No shared early outs loaded.';
            empty.style.cssText = 'color:#8b949e; font-size:12px;';
            list.appendChild(empty);
            return;
        }
        let lastShift = '';
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            if (row.shiftId !== lastShift) {
                lastShift = row.shiftId;
                const head = document.createElement('div');
                head.textContent = row.current ? ('This shift · ' + row.shiftId) : row.shiftId;
                head.style.cssText = 'font-size:12px; font-weight:800; margin-top:8px;';
                list.appendChild(head);
            }
            const line = document.createElement('div');
            line.style.cssText = 'font-size:12px; font-weight:650; padding:6px 0; border-top:1px solid #30363d; white-space:pre-wrap;';
            const bits = [row.login + ' leaving at ' + row.said];
            if (row.station) bits.push(row.station);
            if (row.markedBy) bits.push('recorded by ' + row.markedBy);
            if (row.markedAt) bits.push('marked ' + row.markedAt);
            line.textContent = bits.join('\n');
            list.appendChild(line);
        }
    }

    function openPanel() {
        if (document.getElementById(PANEL_ID)) return;
        const card = document.createElement('div');
        card.id = PANEL_ID;
        card.style.cssText = 'position:fixed; left:50%; top:50%; transform:translate(-50%, -50%); z-index:2147483647; ' +
            'width:min(520px, calc(100vw - 24px)); max-height:min(70vh, 560px); overflow:hidden; padding:12px; ' +
            'display:flex; flex-direction:column; border-radius:10px; background:#161b22; color:#fff; border:1px solid #30363d; ' +
            'box-shadow:0 8px 24px rgba(0,0,0,.45); font-family:Segoe UI,system-ui,sans-serif;';
        const header = document.createElement('div');
        header.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:8px;';
        const title = document.createElement('div');
        title.textContent = 'Early out document';
        title.style.cssText = 'font:800 14px Segoe UI,system-ui,sans-serif;';
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = 'Close';
        close.style.cssText = 'padding:7px 10px; border-radius:6px; border:1px solid #8b949e; background:#0d1117; ' +
            'color:#fff; font:800 12px Segoe UI,system-ui,sans-serif; cursor:pointer;';
        close.addEventListener('click', function () { card.remove(); });
        const ask = document.createElement('div');
        ask.textContent = 'This is the shared document. It shows an early out after that laptop’s write lands.';
        ask.style.cssText = 'font-size:12px; color:#8b949e; margin:6px 0 8px;';
        const status = document.createElement('div');
        status.setAttribute('data-document-status', '');
        status.style.cssText = 'font-size:12px; font-weight:700; margin-bottom:6px;';
        const list = document.createElement('div');
        list.setAttribute('data-document-list', '');
        list.style.cssText = 'overflow:auto; min-height:0; flex:1 1 auto;';
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex; gap:6px; margin-top:8px;';
        const refresh = document.createElement('button');
        refresh.type = 'button';
        refresh.textContent = 'Refresh';
        refresh.style.cssText = 'flex:1 1 auto; padding:7px 10px; border-radius:6px; border:1px solid #f5c518; ' +
            'background:#f5c518; color:#000; font:800 12px Segoe UI,system-ui,sans-serif; cursor:pointer;';
        refresh.addEventListener('click', function () { readDocument(); });
        const debug = document.createElement('button');
        debug.type = 'button';
        debug.textContent = 'Copy debug';
        debug.style.cssText = 'padding:7px 10px; border-radius:6px; border:1px solid #58a6ff; background:#0d1117; ' +
            'color:#fff; font:800 12px Segoe UI,system-ui,sans-serif; cursor:pointer;';
        debug.addEventListener('click', function () { copyDebug(debug); });
        header.appendChild(title);
        header.appendChild(close);
        actions.appendChild(refresh);
        actions.appendChild(debug);
        card.appendChild(header);
        card.appendChild(ask);
        card.appendChild(status);
        card.appendChild(list);
        card.appendChild(actions);
        document.body.appendChild(card);
        paint();
        readDocument();
    }

    function ensureButton() {
        if (!onAssignments() || !document.body) {
            const old = document.getElementById(BUTTON_ID);
            if (old) old.remove();
            const panel = document.getElementById(PANEL_ID);
            if (panel) panel.remove();
            return;
        }
        if (document.getElementById(BUTTON_ID)) return;
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.textContent = 'Early out document';
        button.style.cssText = 'position:fixed; left:16px; bottom:16px; z-index:2147483646; padding:8px 12px; ' +
            'border-radius:8px; border:1px solid #f5c518; background:#f5c518; color:#000; ' +
            'font:800 12px Segoe UI,system-ui,sans-serif; cursor:pointer;';
        button.addEventListener('click', openPanel);
        document.body.appendChild(button);
        paint();
    }

    function install() {
        ensureButton();
        setInterval(ensureButton, 2000);
        setInterval(function () {
            if (onAssignments()) readDocument();
        }, POLL_MS);
        readDocument();
    }

    if (typeof window !== 'undefined' && window.__EARLY_OUT_DOCUMENT_TEST) {
        window.__earlyOutDocument = {
            rowsFromDocument: rowsFromDocument,
            documentSummary: documentSummary,
            shiftId: shiftId
        };
        return;
    }
    install();
})();
