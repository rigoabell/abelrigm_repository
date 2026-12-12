import assert from "node:assert/strict";
import fs from "node:fs";

const root = new URL("../", import.meta.url);
const remote = JSON.parse(fs.readFileSync(new URL("docs/inventory/remote.json", root), "utf8"));
const catalog = JSON.parse(fs.readFileSync(new URL("docs/data/tampermonkey.json", root), "utf8"));
const host = new URL(remote.uploadUrl).host;

function pair(name) {
  const txt = fs.readFileSync(new URL("docs/downloads/" + name + ".txt", root), "utf8");
  const user = fs.readFileSync(new URL("docs/downloads/" + name + ".user.js", root), "utf8");
  assert.equal(txt, user);
  return txt;
}

const lpn = pair("lpn-deleter");
const container = pair("aft-deleteitems-auto-click");
const lpnEntry = catalog.find((tool) => tool.id === "lpn-deleter");
const containerEntry = catalog.find((tool) => tool.id === "aft-deleteitems-auto-click");

assert.equal(lpnEntry.version, "2.7");
assert.equal(containerEntry.version, "3.7.0");
assert.match(lpn, /@version\s+2\.7/);
assert.match(container, /@version\s+3\.7\.0/);
assert.match(lpn, new RegExp("@connect\\s+" + host.replace(/\./g, "\\.")));
assert.match(container, new RegExp("@connect\\s+" + host.replace(/\./g, "\\.")));
assert.match(lpn, /const ACCESS_TOOL = 'lpn'/);
assert.match(container, /const ACCESS_TOOL = 'container'/);
assert.match(lpn, /if \(!accessAllows\(\)\)/);
assert.match(container, /if \(!accessAllows\(\)\)/);
assert.match(lpn, /A grant lasts 5 hours/);
assert.match(container, /A grant lasts 5 hours/);
assert.equal(lpn.includes(remote.uploadUrl), true);
assert.equal(container.includes(remote.uploadUrl), true);

for (const src of [lpn, container]) {
  const start = src.indexOf("function runStep()");
  const next = src.indexOf("\n    function ", start + 20);
  const body = src.slice(start, next);
  const guard = body.indexOf("if (!accessAllows())");
  const click = body.indexOf(".click()");
  assert.ok(guard > 0);
  if (click !== -1) assert.ok(guard < click);
}
