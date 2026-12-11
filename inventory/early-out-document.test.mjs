import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = fs.readFileSync(new URL("docs/downloads/mem3-early-out-document.user.js", root), "utf8");
const published = fs.readFileSync(new URL("docs/downloads/mem3-early-out-document.txt", root), "utf8");
assert.equal(published, src);
assert.match(src, /@version\s+1\.0\.0/);
assert.match(src, /extendsclass\.com\/api\/json-storage\/bin\/edfeccc/);
assert.match(src, /Early out document/);
assert.match(src, /Copy debug/);
assert.equal(src.includes("method: 'PUT'"), false);
assert.equal(src.includes('method: "PUT"'), false);

const catalog = JSON.parse(fs.readFileSync(new URL("docs/data/tampermonkey.json", root), "utf8"));
const entry = catalog.find((item) => item.id === "mem3-early-out-document");
assert.equal(entry.version, "1.0.0");
assert.equal(entry.file, "downloads/mem3-early-out-document.txt");
assert.equal(entry.downloadName, "Early Out Document (abelrigm).txt");
assert.match(entry.detail, /does not write/);

const sandbox = {
    window: {},
    document: { body: null, getElementById() { return null; } },
    location: { href: "http://local/MEM3/assignments", pathname: "/MEM3/assignments" },
    setInterval() {},
    setTimeout() {},
    Date
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.__EARLY_OUT_DOCUMENT_TEST = true;
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: "mem3-early-out-document.user.js" });

const api = sandbox.__earlyOutDocument;
const now = new Date();
const current = api.shiftId(now);
const doc = {
    rev: 9,
    shifts: {
        "2026-11-13-days": [
            { id: "old-01:00 PM", login: "oldperson", said: "01:00 PM", status: "said" },
            { id: "gone-02:00 PM", login: "gone", said: "02:00 PM", status: "cancelled" }
        ],
        [current]: [
            { id: "new-03:00 PM", login: "newperson", said: "03:00 PM", status: "said", station: "Station 1", markedBy: "abelrigm", markedAt: "02:00 PM" },
            { id: "off-04:00 PM", login: "leftperson", said: "04:00 PM", status: "off" }
        ]
    }
};
const rows = api.rowsFromDocument(doc, now);
assert.equal(rows[0].login, "newperson");
assert.equal(rows[0].current, true);
assert.equal(rows.some((row) => row.login === "leftperson"), false);
assert.equal(rows.some((row) => row.login === "gone"), false);
assert.equal(rows.some((row) => row.login === "oldperson"), true);
assert.equal(api.documentSummary(doc, now).shifts[current].open, 1);
assert.equal(api.documentSummary(doc, now).rev, 9);
