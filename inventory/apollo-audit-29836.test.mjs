import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = fs.readFileSync(
  new URL("../docs/downloads/apollo-audit-login-helper-29836.txt", import.meta.url),
  "utf8",
);

function loadCore() {
  const start = source.indexOf("/* core:start */");
  const end = source.indexOf("/* core:end */");
  assert.ok(start >= 0 && end > start, "core markers");
  const body = source.slice(start + "/* core:start */".length, end);
  return new Function(`${body}
    return {
      headerLabel,
      isLpnHeader,
      lpnColumn,
      uniqueRecentLpns,
      recentLpnDetails,
      resolveAuditLpns,
      historyLpnsFromHtml,
      discoverHistoryUrls,
    };
  `)();
}

const core = loadCore();
const headers = ["Date (CST)", "OP", "RS", "ASIN", "FNSku", "FCSku", "LPN", "Person"];

function row(date, lpn) {
  return [date, "R", "", "B0F8QP292C", "B0F8QP292C", "ZZPQSVPH4J", lpn, "williejf"];
}

test("keeps the first three unique inventory-history LPNs and their dates", () => {
  const rows = [
    row("2026-11-05 15:29:26", "LPNNJ6XPTRZJX"),
    row("2026-11-05 15:29:26", "LPNNJ6XPTRZJX"),
    row("2026-11-05 15:10:39", "LPNNJ6BR39P8R"),
    row("2026-10-29 09:32:05", "LPNNH6Q93ZCSL"),
    row("2026-10-29 08:23:55", "LPNGSAD183918"),
  ];
  assert.deepEqual(core.recentLpnDetails(headers, rows, 3), [
    { lpn: "LPNNJ6XPTRZJX", date: "2026-11-05 15:29:26" },
    { lpn: "LPNNJ6BR39P8R", date: "2026-11-05 15:10:39" },
    { lpn: "LPNNH6Q93ZCSL", date: "2026-10-29 09:32:05" },
  ]);
});

test("reads dates when DataTables headers are blank and the LPN label is an aria sort string", () => {
  const labeled = ["", "", "", "", "", "", "LPN: activate to sort column ascending", ""];
  const blank = ["", "", "", "", "", "", "", ""];
  const rows = [
    row("2026-11-05 15:29:26", "LPNNJ6XPTRZJX"),
    row("2026-11-05 15:10:39", "LPNNJ6BR39P8R"),
  ];
  assert.equal(core.headerLabel(labeled[6]), "LPN");
  assert.equal(core.lpnColumn(labeled), 6);
  assert.equal(core.lpnColumn(blank), 6);
  assert.deepEqual(core.recentLpnDetails(blank, rows, 3), [
    { lpn: "LPNNJ6XPTRZJX", date: "2026-11-05 15:29:26" },
    { lpn: "LPNNJ6BR39P8R", date: "2026-11-05 15:10:39" },
  ]);
});

test("userscript loads history LPNs instead of generating them", () => {
  assert.match(source, /@version\s+1\.4\.1/);
  assert.match(source, /GM_xmlhttpRequest/);
  assert.match(source, /function wakeHistoryPage/);
  assert.match(source, /active: true/);
  assert.match(source, /const HISTORY_TIMEOUT_MS = 10000/);
  assert.doesNotMatch(source, /45000|40000/);
  assert.match(source, /const LAST_LPNS_KEY = "apollo29836LastHistoryLpns"/);
  assert.match(source, /function clearLogins\(\) \{\s*saveLogins\(\[\]\);\s*\}/);
  assert.doesNotMatch(source, /removeItem\(LAST_LPNS_KEY\)/);
  assert.match(source, /apollo-helper-run-all/);
  assert.match(source, /const RUN_ALL_KEY = "apollo29836RunAll"/);
  assert.match(source, /apollo-helper-pick/);
  assert.match(source, /function getAuditTarget/);
  assert.match(source, /apollo29836-lpn/);
  assert.match(source, /function fillHistoryLpns/);
  assert.doesNotMatch(source, /function fillRandomLpns|function generateRandomLpn|LPNN\$\{/);
  assert.match(source, /attachShadow/);
  assert.match(source, /Run next audit/);
  assert.match(source, /Run all/);
});

test("a history timeout reuses the previous audit LPNs", () => {
  const previous = [
    { lpn: "LPNNJ6XPTRZJX", date: "2026-11-05 15:29:26" },
    { lpn: "LPNNJ6BR39P8R", date: "2026-11-05 15:10:39" },
    { lpn: "LPNNH6Q93ZCSL", date: "2026-10-29 09:32:05" },
  ];
  assert.deepEqual(
    core.resolveAuditLpns({ lpns: [], details: [], empty: false, error: "Timed out waiting for inventory history." }, previous),
    {
      details: previous,
      lpns: previous.map((item) => item.lpn),
      source: "previous-audit",
      timedOut: true,
    },
  );
  assert.deepEqual(
    core.resolveAuditLpns({ lpns: [], details: [], empty: false, error: "Inventory history did not finish loading." }, previous).source,
    "previous-audit",
  );
});

test("a loaded empty history does not reuse the previous audit LPNs", () => {
  const previous = [{ lpn: "LPNNJ6XPTRZJX", date: "" }];
  const resolved = core.resolveAuditLpns(
    { lpns: [], details: [], empty: true, error: "" },
    previous,
  );
  assert.deepEqual(resolved.lpns, []);
  assert.equal(resolved.timedOut, false);
});

test("live inventory history replaces the fallback", () => {
  const previous = [{ lpn: "LPNNJ6XPTRZJX", date: "old" }];
  const resolved = core.resolveAuditLpns(
    {
      lpns: ["LPNNJ6BR39P8R"],
      details: [{ lpn: "LPNNJ6BR39P8R", date: "2026-11-05 15:10:39" }],
      empty: false,
      error: "",
    },
    previous,
  );
  assert.equal(resolved.source, "inventory-history");
  assert.deepEqual(resolved.lpns, ["LPNNJ6BR39P8R"]);
});

test("a timeout with no saved LPNs submits nothing", () => {
  const resolved = core.resolveAuditLpns(
    { lpns: [], details: [], empty: false, error: "Timed out waiting for inventory history." },
    [],
  );
  assert.deepEqual(resolved.lpns, []);
  assert.equal(resolved.timedOut, true);
});

test("reads the three newest LPNs from inventory-history HTML", () => {
  const html = `
    <table id="table-inventory-history">
      <thead><tr>
        <th>Date (CST)</th><th>OP</th><th>RS</th><th>ASIN</th><th>FNSku</th><th>FCSku</th><th>LPN</th><th>Person</th>
      </tr></thead>
      <tbody>
        <tr><td>2026-12-09 09:40:25</td><td>R</td><td></td><td>A</td><td>A</td><td>Z</td><td>LPNNJ6B92NHG6</td><td>williejf</td></tr>
        <tr><td>2026-12-09 09:40:25</td><td>R</td><td></td><td>A</td><td>A</td><td>Z</td><td>LPNNJ6B92NHG6</td><td>williejf</td></tr>
        <tr><td>2026-12-03 15:54:25</td><td>R</td><td></td><td>A</td><td>A</td><td>Z</td><td>LPNNJ6HRBWC98</td><td>williejf</td></tr>
        <tr><td>2026-12-03 11:11:54</td><td>R</td><td></td><td>A</td><td>A</td><td>Z</td><td>LPNNH6W4GDTM8</td><td>williejf</td></tr>
      </tbody>
    </table>`;
  assert.deepEqual(core.historyLpnsFromHtml(html, 3), [
    { lpn: "LPNNJ6B92NHG6", date: "2026-12-09 09:40:25" },
    { lpn: "LPNNJ6HRBWC98", date: "2026-12-03 15:54:25" },
    { lpn: "LPNNH6W4GDTM8", date: "2026-12-03 11:11:54" },
  ]);
  assert.deepEqual(core.historyLpnsFromHtml("<p>no table</p>", 3), []);
});

test("finds an inventory-history section URL in the results page", () => {
  const html = `<div data-url="/MEM3/sections/inventory-history?s=tellisgm"></div>`;
  assert.deepEqual(
    core.discoverHistoryUrls(html, "https://qifcr.na.aftx.amazonoperations.app/MEM3/results?s=tellisgm"),
    ["https://qifcr.na.aftx.amazonoperations.app/MEM3/sections/inventory-history?s=tellisgm"],
  );
});
