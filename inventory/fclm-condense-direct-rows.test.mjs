import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const src = fs.readFileSync(new URL("docs/downloads/fclm-condense-direct-rows.user.js", root), "utf8");
const published = fs.readFileSync(new URL("docs/downloads/fclm-condense-direct-rows.txt", root), "utf8");
assert.equal(published, src);
assert.match(src, /@version\s+1\.0\.9/);
assert.match(src, /raw\.githubusercontent\.com\/rigoabell\/abelrigm_repository\/main\/docs\/downloads\/fclm-condense-direct-rows\.user\.js/);

const catalog = JSON.parse(fs.readFileSync(new URL("docs/data/tampermonkey.json", root), "utf8"));
const entry = catalog.find((item) => item.id === "fclm-condense-direct-rows");
assert.equal(entry.version, "1.0.9");
assert.equal(entry.file, "downloads/fclm-condense-direct-rows.txt");
assert.match(entry.detail, /one purple/);
assert.match(entry.detail, /Hide clocked-in/);
assert.match(entry.detail, /Whomst edited/);
assert.match(src, /Copy debug/);
assert.equal(entry.category, "FCLM");

function matches(el, sel) {
  if (!el || !el.tagName) return false;
  let rest = sel.trim();
  if (rest === "*") return true;
  const attrs = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, body) => {
    attrs.push(body);
    return "";
  });
  let tag = "";
  let classes = [];
  if (rest.startsWith(".")) classes = rest.split(".").filter(Boolean);
  else {
    const bits = rest.split(".");
    tag = (bits[0] || "").toUpperCase();
    classes = bits.slice(1).filter(Boolean);
  }
  if (tag && el.tagName !== tag) return false;
  for (const name of classes) if (!el.classList.contains(name)) return false;
  for (const attr of attrs) {
    const parsed = /([\w-]+)\s*([~|^$*]?=)\s*"?([^"\]]+)"?/.exec(attr);
    if (!parsed) {
      if (!el.hasAttribute(attr.trim())) return false;
      continue;
    }
    const value = el.getAttribute(parsed[1]);
    if (value == null) return false;
    if (parsed[2] === "=" && value !== parsed[3]) return false;
    if (parsed[2] === "*=" && !String(value).includes(parsed[3])) return false;
    if (parsed[2] === "^=" && !String(value).startsWith(parsed[3])) return false;
  }
  return true;
}

function queryAll(rootNode, selector) {
  const selectors = selector.split(",").map((part) => part.trim());
  const out = [];
  function walk(node) {
    for (const child of node.children || []) {
      if (selectors.some((sel) => matches(child, sel))) out.push(child);
      walk(child);
    }
  }
  walk(rootNode);
  return out;
}

function relink(parent) {
  const kids = parent.children || [];
  for (let i = 0; i < kids.length; i++) {
    kids[i].previousElementSibling = i > 0 ? kids[i - 1] : null;
    kids[i].nextElementSibling = i + 1 < kids.length ? kids[i + 1] : null;
    kids[i].parentNode = parent;
  }
}

function createDocument() {
  function createElement(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      type: "",
      children: [],
      style: {},
      attrs: {},
      listeners: {},
      ownerDocument: null,
      parentNode: null,
      previousElementSibling: null,
      nextElementSibling: null,
      _text: "",
      _html: null,
    };
    node.classList = {
      add(name) {
        const set = node.className.split(/\s+/).filter(Boolean);
        if (!set.includes(name)) set.push(name);
        node.className = set.join(" ");
      },
      remove(name) {
        node.className = node.className.split(/\s+/).filter((item) => item && item !== name).join(" ");
      },
      contains(name) {
        return node.className.split(/\s+/).includes(name);
      },
    };
    node.setAttribute = (key, value) => {
      node.attrs[key] = String(value);
      if (key === "id") node.id = String(value);
      if (key === "class") node.className = String(value);
    };
    node.getAttribute = (key) => (Object.prototype.hasOwnProperty.call(node.attrs, key) ? node.attrs[key] : null);
    node.hasAttribute = (key) => Object.prototype.hasOwnProperty.call(node.attrs, key);
    node.removeAttribute = (key) => { delete node.attrs[key]; };
    node.addEventListener = (type, fn) => {
      (node.listeners[type] || (node.listeners[type] = [])).push(fn);
    };
    node.appendChild = (child) => {
      child.parentNode = node;
      node.children.push(child);
      relink(node);
      return child;
    };
    node.insertBefore = (child, ref) => {
      if (child.parentNode && child.parentNode.children) {
        child.parentNode.children = child.parentNode.children.filter((item) => item !== child);
        relink(child.parentNode);
      }
      const index = ref ? node.children.indexOf(ref) : -1;
      if (index < 0) node.children.push(child);
      else node.children.splice(index, 0, child);
      relink(node);
      return child;
    };
    node.removeChild = (child) => {
      node.children = node.children.filter((item) => item !== child);
      child.parentNode = null;
      relink(node);
      return child;
    };
    node.remove = () => {
      if (node.parentNode) node.parentNode.removeChild(node);
    };
    node.contains = (other) => {
      let current = other;
      while (current) {
        if (current === node) return true;
        current = current.parentNode;
      }
      return false;
    };
    node.querySelectorAll = (sel) => queryAll(node, sel);
    node.querySelector = (sel) => queryAll(node, sel)[0] || null;
    node.closest = (sel) => {
      let current = node;
      while (current) {
        if (matches(current, sel)) return current;
        current = current.parentNode;
      }
      return null;
    };
    Object.defineProperty(node, "textContent", {
      get() {
        if (node.children.length) return node.children.map((child) => child.textContent || "").join("");
        return node._text || "";
      },
      set(value) {
        node._text = String(value);
        node._html = null;
        node.children = [];
      },
    });
    Object.defineProperty(node, "innerHTML", {
      get() {
        if (node._html != null && !node.children.length) return node._html;
        return node.textContent;
      },
      set(value) {
        node._html = String(value);
        node._text = String(value).replace(/<[^>]+>/g, "");
        node.children = [];
      },
    });
    return node;
  }

  const document = {
    tagName: "#document",
    children: [],
    readyState: "complete",
    createElement,
    getElementById(id) {
      const all = queryAll(document, "*");
      return all.find((node) => node.id === id) || null;
    },
    querySelector(sel) { return queryAll(document, sel)[0] || null; },
    querySelectorAll(sel) { return queryAll(document, sel); },
  };
  const head = createElement("head");
  const body = createElement("body");
  head.ownerDocument = document;
  body.ownerDocument = document;
  document.head = head;
  document.body = body;
  document.documentElement = body;
  document.children = [head, body];
  head.parentNode = document;
  body.parentNode = document;
  const originalCreate = document.createElement;
  document.createElement = (tag) => {
    const node = originalCreate(tag);
    node.ownerDocument = document;
    return node;
  };
  return document;
}

function cell(doc, className, text) {
  const node = doc.createElement("td");
  node.className = className;
  node.textContent = text;
  return node;
}

function percentBar(doc, left, width) {
  const node = doc.createElement("p");
  node.className = "time-segment";
  node.setAttribute("style", `left:${left}%; width:${width}%;`);
  return node;
}

function bar(doc, left, width, color) {
  const node = doc.createElement("div");
  node.className = "segment direct";
  node.setAttribute("style", `margin-left: ${left}px; width: ${width}px; height: 14px; background: ${color || "#7b2cbf"};`);
  return node;
}

function row(doc, className, values, graphic) {
  const tr = doc.createElement("tr");
  tr.className = className;
  ["name", "start", "end", "rightAlign", "chart"].forEach((className, index) => {
    const td = cell(doc, className, values[index] || "");
    if (index === 4 && graphic) td.appendChild(graphic);
    tr.appendChild(td);
  });
  return tr;
}

function buildTable(specs) {
  const doc = createDocument();
  const table = doc.createElement("table");
  table.className = "ganttChart";
  const tbody = doc.createElement("tbody");
  tbody.appendChild(row(doc, "header", ["Name", "Start", "End", "Duration", "Hours"], null));
  const header = tbody.children[0];
  header.children.forEach((td) => { td.tagName = "TH"; });
  specs.forEach((spec) => {
    const graphic = spec.image
      ? null
      : (spec.percent
        ? percentBar(doc, spec.percent.left, spec.percent.width)
        : bar(doc, spec.left, spec.width, spec.color));
    const tr = row(doc, spec.className, [spec.name, spec.start, spec.end, spec.duration, ""], graphic);
    if (spec.image) {
      const chart = tr.children[4];
      spec.image.forEach((img) => {
        const node = doc.createElement("img");
        node.setAttribute("width", String(img.width));
        node.setAttribute("height", String(img.height));
        chart.appendChild(node);
      });
    }
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  doc.body.appendChild(table);
  return { doc, table };
}

function load(doc, boot) {
  const sandbox = {
    document: doc,
    window: { addEventListener() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    console,
    setTimeout,
    clearTimeout,
    FCLM_CONDENSE_NO_BOOT: !boot,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "fclm-condense-direct-rows.user.js" });
  return sandbox.FCLMCondenseDirectRows;
}

function text(value) {
  return String(value ?? "");
}

function visibleNames(table) {
  return table.querySelectorAll("tr")
    .filter((tr) => tr.style.display !== "none" && !tr.classList.contains("fclm-direct-collapsed"))
    .map((tr) => text(tr.children[0] && tr.children[0].textContent));
}

function mergedBars(table) {
  return table.querySelectorAll(".fclm-direct-merged-bar").map((el) => text(el.getAttribute("style")));
}

const morning = buildTable([
  { className: "clock-seg on-clock", name: "OnClock/Paid", start: "12/10/26 06:00:00", end: "12/10/26 12:32:00", duration: "392.00", left: 0, width: 392 },
  { className: "function-seg direct", name: "Returns Processed>Primary Grading", start: "12/10/26 07:07:00", end: "12/10/26 07:47:00", duration: "40.00", left: 67, width: 40 },
  { className: "function-seg direct", name: "Returns Processed>Primary Grading", start: "12/10/26 07:47:30", end: "12/10/26 08:07:30", duration: "20.00", left: 108, width: 20 },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 08:08:00", end: "12/10/26 08:23:00", duration: "15.00", left: 129, width: 15 },
  { className: "clock-seg off-clock", name: "OnClock/UnPaid", start: "12/10/26 12:32:00", end: "12/10/26 13:22:00", duration: "50.00", left: 392, width: 50 },
  { className: "function-seg direct", name: "Returns Processed>Primary Grading", start: "12/10/26 13:22:00", end: "12/10/26 14:22:00", duration: "60.00", left: 442, width: 60 },
  { className: "function-seg direct", name: "Returns Processed>Primary Grading", start: "12/10/26 14:22:10", end: "12/10/26 14:32:10", duration: "10.00", left: 503, width: 10 },
]);

const api = load(morning.doc, false);
const first = api.condenseTable(morning.table);
assert.equal(first.hidden, 3);
assert.equal(first.stretches, 2);
assert.deepEqual(visibleNames(morning.table), [
  "Name",
  "OnClock/Paid",
  "Direct work · Returns Processed>Primary Grading · Pack>Singles",
  "OnClock/UnPaid",
  "Returns Processed>Primary Grading",
]);
assert.equal(text(morning.table.querySelectorAll("tr")[2].children[1].textContent), "12/10/26 07:07:00");
assert.equal(text(morning.table.querySelectorAll("tr")[2].children[2].textContent), "12/10/26 08:23:00");
assert.equal(text(morning.table.querySelectorAll("tr")[2].children[3].textContent), "75.00");
const afternoon = morning.table.querySelectorAll("tr").find((tr) => text(tr.children[1] && tr.children[1].textContent) === "12/10/26 13:22:00");
assert.equal(text(afternoon.children[3].textContent), "70.00");
const styles = mergedBars(morning.table);
assert.equal(styles.length, 2);
assert.match(styles[0], /left:67px/);
assert.match(styles[0], /width:77px/);
assert.match(styles[0], /background:#7b2cbf/);
assert.match(styles[1], /left:442px/);
assert.match(styles[1], /width:71px/);
const again = api.condenseTable(morning.table);
assert.equal(again.hidden, 0);
assert.equal(again.stretches, 0);
assert.equal(mergedBars(morning.table).length, 2);

api.restoreTable(morning.table);
assert.equal(visibleNames(morning.table).length, 8);
assert.equal(mergedBars(morning.table).length, 0);
assert.equal(text(morning.table.querySelectorAll("tr")[2].children[3].textContent), "40.00");
assert.equal(text(morning.table.querySelectorAll("tr")[2].children[0].textContent), "Returns Processed>Primary Grading");

const split = buildTable([
  { className: "clock-seg", name: "OnClock/Paid", start: "12/10/26 06:00:00", end: "12/10/26 10:00:00", duration: "240.00", left: 0, width: 240 },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 06:10:00", end: "12/10/26 06:40:00", duration: "30.00", left: 10, width: 30 },
  { className: "function-seg indirect", name: "Indirect", start: "12/10/26 06:40:00", end: "12/10/26 07:00:00", duration: "20.00", left: 40, width: 20, color: "#e6b800" },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 07:00:00", end: "12/10/26 07:20:00", duration: "20.00", left: 60, width: 20 },
  { className: "function-seg", name: "Time Off Task", start: "12/10/26 07:20:00", end: "12/10/26 07:30:00", duration: "10.00", left: 80, width: 10, color: "#cc3333" },
]);
const splitApi = load(split.doc, false);
assert.equal(splitApi.isWorkRow(split.table.querySelectorAll("tr")[2]), true);
assert.equal(splitApi.isWorkRow(split.table.querySelectorAll("tr")[3]), false);
assert.equal(splitApi.isWorkRow(split.table.querySelectorAll("tr")[5]), false);
const splitResult = splitApi.condenseTable(split.table);
assert.equal(splitResult.hidden, 0);
assert.equal(splitResult.stretches, 0);
assert.equal(mergedBars(split.table).length, 0);
assert.equal(visibleNames(split.table).filter((name) => name === "Pack>Singles").length, 2);

const green = buildTable([
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 08:00:00", end: "12/10/26 08:30:00", duration: "30.00", left: 10, width: 30 },
  { className: "function-seg", name: "Other>Path", start: "12/10/26 08:30:00", end: "12/10/26 08:40:00", duration: "10.00", left: 40, width: 10, color: "#2e8b57" },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 08:40:00", end: "12/10/26 09:00:00", duration: "20.00", left: 50, width: 20 },
]);
const greenApi = load(green.doc, false);
assert.equal(greenApi.isWorkRow(green.table.querySelectorAll("tr")[2]), false);
const greenResult = greenApi.condenseTable(green.table);
assert.equal(greenResult.hidden, 0);
assert.equal(greenResult.stretches, 0);

const images = buildTable([
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 09:00:00", end: "12/10/26 09:40:00", duration: "40.00", image: [{ width: 100, height: 1 }, { width: 40, height: 12 }] },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 09:41:00", end: "12/10/26 09:51:00", duration: "10.00", image: [{ width: 142, height: 1 }, { width: 10, height: 12 }] },
]);
const imageApi = load(images.doc, false);
const imageResult = imageApi.condenseTable(images.table);
assert.equal(imageResult.hidden, 1);
assert.equal(imageResult.stretches, 1);
assert.match(mergedBars(images.table)[0], /left:100px/);
assert.match(mergedBars(images.table)[0], /width:52px/);
assert.equal(text(images.table.querySelectorAll("tr")[1].children[3].textContent), "50.00");

const gap = buildTable([
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 10:00:00", end: "12/10/26 10:20:00", duration: "20.00", left: 10, width: 20 },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 10:40:00", end: "12/10/26 11:00:00", duration: "20.00", left: 50, width: 20 },
]);
const gapApi = load(gap.doc, false);
const gapResult = gapApi.condenseTable(gap.table);
assert.equal(gapResult.hidden, 1);
assert.equal(gapResult.stretches, 1);
const gapBars = mergedBars(gap.table);
assert.equal(gapBars.length, 2);
assert.match(gapBars[0], /left:10px/);
assert.match(gapBars[1], /left:50px/);
assert.equal(visibleNames(gap.table).filter((name) => name.indexOf("Pack>Singles") !== -1).length, 1);

const bootDoc = buildTable([
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 06:00:00", end: "12/10/26 06:30:00", duration: "30.00", left: 0, width: 30 },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 06:30:00", end: "12/10/26 07:00:00", duration: "30.00", left: 30, width: 30 },
]);
load(bootDoc.doc, true);
assert.equal(bootDoc.doc.querySelector(".fclm-condense-debug").textContent, "Copy debug");
assert.equal(visibleNames(bootDoc.table).filter((name) => name.indexOf("Pack>Singles") !== -1).length, 1);
const toggle = bootDoc.doc.querySelector(".fclm-condense-direct-toggle");
assert.equal(toggle.textContent, "Show each path");
toggle.listeners.click.forEach((fn) => fn({ preventDefault() {} }));
assert.equal(visibleNames(bootDoc.table).filter((name) => name === "Pack>Singles").length, 2);
assert.equal(bootDoc.doc.querySelector(".fclm-condense-direct-toggle").textContent, "Condense work rows");

const report = api.debugReport(morning.doc);
assert.match(report, /function-seg direct/);
assert.match(report, /OnClock\/Paid/);
assert.match(report, /margin-left: 67px/);
assert.match(report, /consecutive work runs:/);
const percent = buildTable([
  { className: "function-seg indirect", name: "C-Returns Processed\u2666Primary Grading", start: "12/10/26 06:56:00", end: "12/10/26 07:20:09", duration: "24:09", percent: { left: 28.89, width: 1.68 } },
  { className: "function-seg direct", name: "C-Returns Processed\u2666Primary Grading", start: "12/10/26 07:20:09", end: "12/10/26 07:24:18", duration: "04:08", percent: { left: 30.57, width: 0.29 } },
  { className: "function-seg direct", name: "C-Returns Processed\u2666C-Return Bypass", start: "12/10/26 07:24:18", end: "12/10/26 07:25:47", duration: "01:29", percent: { left: 30.85, width: 0.1 } },
  { className: "function-seg direct", name: "C-Returns Processed\u2666Primary Grading", start: "12/10/26 07:25:47", end: "12/10/26 07:39:53", duration: "14:05", percent: { left: 30.96, width: 0.98 } },
]);
const percentApi = load(percent.doc, false);
const percentResult = percentApi.condenseTable(percent.table);
assert.equal(percentResult.hidden, 2);
assert.equal(percentResult.stretches, 1);
const percentBars = mergedBars(percent.table);
assert.equal(percentBars.length, 1);
assert.match(percentBars[0], /left:30\.57%/);
assert.match(percentBars[0], /width:1\.37%/);
assert.match(percentBars[0], /background:#9900cc/);
assert.match(percentBars[0], /height:14px/);
assert.match(percentBars[0], /top:1px/);
assert.doesNotMatch(percentBars[0], /bottom:/);
assert.doesNotMatch(percentBars[0], /height:auto/);
assert.equal(percent.table.querySelector(".fclm-direct-merged-bar").tagName, "P");
assert.equal(percent.table.querySelector(".fclm-direct-merged-bar").classList.contains("time-segment"), true);
percentApi.condenseTable(percent.table);
assert.equal(mergedBars(percent.table).length, 1);
const percentReport = percentApi.debugReport(percent.doc);
assert.match(percentReport, /fclm-direct-merged-bar/);
assert.match(percentReport, /height:14px/);
assert.match(percentReport, /width:1\.37%/);

const liveSpan = [
  [30.5671, 0.28741], [30.8545, 0.103175], [30.9577, 0.978923], [31.9366, 0.123657],
  [32.0602, 0.964417], [33.0247, 0.084537], [33.1092, 0.460086], [33.5693, 0.285608],
  [33.8549, 0.502988], [34.3579, 0.0834676], [34.4413, 0.153573], [34.5949, 0.335656],
  [34.9306, 0.0717801], [35.0024, 0.416692], [35.419, 0.29134], [35.7104, 0.0628241],
  [35.7732, 0.924051], [36.6973, 0.0611632], [36.7584, 0.182042],
];
const live = buildTable(liveSpan.map(([left, width], index) => ({
  className: "function-seg direct",
  name: index % 2 ? "C-Returns Processed\u2666C-Return Bypass" : "C-Returns Processed\u2666Primary Grading",
  start: "12/10/26 07:20:09",
  end: "12/10/26 07:21:09",
  duration: "01:00",
  percent: { left, width },
})));
const liveApi = load(live.doc, false);
const liveResult = liveApi.condenseTable(live.table);
assert.equal(liveResult.hidden, 18);
assert.equal(liveResult.stretches, 1);
const liveBars = mergedBars(live.table);
assert.equal(liveBars.length, 1);
assert.match(liveBars[0], /left:30\.57%/);
assert.match(liveBars[0], /width:6\.37%/);
assert.match(liveBars[0], /height:14px/);
assert.equal(text(percent.table.querySelectorAll("tr")[2].children[0].textContent), "C-Returns Processed · Primary Grading, C-Return Bypass");
assert.equal(text(percent.table.querySelectorAll("tr")[2].children[3].textContent), "19:42");
assert.equal(text(percent.table.querySelectorAll("tr")[1].children[3].textContent), "24:09");
assert.equal(percent.table.querySelectorAll("p.time-segment")[1].style.display, "none");
assert.equal(visibleNames(percent.table).includes("C-Returns Processed\u2666Primary Grading"), true);
assert.equal(percentApi.isPurple("rgb(153, 0, 204)"), true);
assert.equal(api.isPurple("#7b2cbf"), true);
assert.equal(api.isPurple("#2e8b57"), false);
assert.equal(api.isPurple("rgb(51, 102, 204)"), false);

const hours = buildTable([
  { className: "clock-seg on-clock paid", name: "OnClock/Paid", start: "12/10/26 06:56:00", end: "12/10/26 12:02:00", duration: "306:00", percent: { left: 28.89, width: 21.25 } },
  { className: "function-seg direct", name: "C-Returns Processed\u2666Primary Grading", start: "12/10/26 07:00:00", end: "12/10/26 07:40:00", duration: "40:00", percent: { left: 30, width: 2 } },
  { className: "function-seg direct", name: "C-Returns Processed\u2666C-Return Bypass", start: "12/10/26 07:40:00", end: "12/10/26 08:13:23", duration: "33:23", percent: { left: 32, width: 2 } },
  { className: "clock-seg off-clock un-paid", name: "OffClock/UnPaid", start: "12/10/26 12:02:00", end: "12/10/26 12:32:00", duration: "30:00", percent: { left: 50, width: 2 } },
]);
const hoursApi = load(hours.doc, false);
const hoursResult = hoursApi.condenseTable(hours.table);
assert.equal(hoursResult.hidden, 1);
assert.equal(hoursResult.stretches, 1);
const paidRow = hours.table.querySelectorAll("tr").find((tr) => text(tr.children[0].textContent) === "OnClock/Paid");
const workRow = hours.table.querySelectorAll("tr").find((tr) => text(tr.children[0].textContent).indexOf("Primary Grading") !== -1);
const unpaidRow = hours.table.querySelectorAll("tr").find((tr) => text(tr.children[0].textContent) === "OffClock/UnPaid");
assert.equal(text(workRow.children[3].textContent), "73:23");
assert.equal(text(paidRow.children[3].textContent), "306:00");
assert.equal(text(unpaidRow.children[3].textContent), "30:00");
const toolbar = hours.table.previousElementSibling;
assert.equal(toolbar.querySelector(".fclm-font-scale"), null);
const clockBtn = toolbar.querySelector(".fclm-clock-toggle");
assert.equal(clockBtn.textContent, "Hide clocked-in rows");
clockBtn.listeners.click.forEach((fn) => fn({ preventDefault() {} }));
assert.equal(paidRow.classList.contains("fclm-clock-hidden"), true);
assert.equal(unpaidRow.classList.contains("fclm-clock-hidden"), false);
assert.equal(workRow.classList.contains("fclm-clock-hidden"), false);
assert.equal(clockBtn.textContent, "Show clocked-in rows");
clockBtn.listeners.click.forEach((fn) => fn({ preventDefault() {} }));
assert.equal(paidRow.classList.contains("fclm-clock-hidden"), false);

const exactHour = buildTable([
  { className: "function-seg direct", name: "Pack\u2666A", start: "12/10/26 08:00:00", end: "12/10/26 08:30:00", duration: "30:00", percent: { left: 10, width: 2 } },
  { className: "function-seg direct", name: "Pack\u2666B", start: "12/10/26 08:30:00", end: "12/10/26 09:00:00", duration: "30:00", percent: { left: 12, width: 2 } },
]);
load(exactHour.doc, false).condenseTable(exactHour.table);
assert.equal(text(exactHour.table.querySelectorAll("tr")[1].children[3].textContent), "60:00");

const blocked = buildTable([
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 06:00:00", end: "12/10/26 06:30:00", duration: "30:00", left: 0, width: 30 },
  { className: "function-seg direct", name: "Pack>Singles", start: "12/10/26 06:30:00", end: "12/10/26 07:00:00", duration: "30:00", left: 30, width: 30 },
]);
const whomstStyle = blocked.doc.createElement("style");
whomstStyle.textContent = ".editor-name{color:#334155}.edit-history-select{width:100%}.previous-bucket{font-size:11px}";
blocked.doc.head.appendChild(whomstStyle);
load(blocked.doc, true);
const wall = blocked.doc.getElementById("fclm-whomst-block");
assert.ok(wall);
assert.match(wall.textContent, /STOP/);
assert.match(wall.textContent, /Whomst edited & Shift Code Display/);
assert.match(wall.textContent, /Firefox/);
assert.match(wall.textContent, /puzzle-piece/);
assert.match(wall.textContent, /Refresh the tab/);
assert.match(wall.textContent, /Leave FCLM Condense Direct Rows on/);
assert.doesNotMatch(wall.textContent, /Chrome/);
assert.doesNotMatch(wall.textContent, /F5/);
const boldNames = wall.querySelectorAll("strong").map((el) => el.textContent);
assert.ok(boldNames.includes("Whomst edited & Shift Code Display"));
assert.ok(boldNames.includes("FCLM Condense Direct Rows"));
const greenWord = wall.querySelectorAll("strong").find((el) => el.textContent === "GREEN");
const greyWord = wall.querySelectorAll("strong").find((el) => el.textContent === "GREY");
const offWord = wall.querySelectorAll("span").find((el) => el.textContent === "off");
assert.match(greenWord.getAttribute("style"), /color:#15803d/);
assert.match(greyWord.getAttribute("style"), /color:#6b7280/);
assert.match(offWord.getAttribute("style"), /color:#6b7280/);
assert.match(wall.getAttribute("style"), /position:fixed/);
assert.equal(blocked.doc.querySelector(".fclm-condense-debug"), null);
assert.equal(visibleNames(blocked.table).filter((name) => name === "Pack>Singles").length, 2);
assert.equal(blocked.doc.body.style.overflow, "hidden");

const editDoc = buildTable([
  { className: "function-seg direct", name: "A\u2666One", start: "12/10-07:20:09", end: "12/10-07:24:18", duration: "04:08", percent: { left: 30, width: 1 } },
  { className: "function-seg direct edited", name: "A\u2666Two", start: "12/10-07:24:18", end: "12/10-07:30:00", duration: "05:42", percent: { left: 31, width: 1 } },
]);
editDoc.doc.URL = "https://fclm-portal.amazon.com/employee/timeDetails?employeeId=200726804&warehouseId=MEM3&startTime=2026-12-10T00:00:00-0600&endTime=2026-12-11T00:00:00-0600";
const shiftList = editDoc.doc.createElement("dl");
const shiftDt = editDoc.doc.createElement("dt");
shiftDt.textContent = "Shift";
const shiftDd = editDoc.doc.createElement("dd");
shiftDd.textContent = "DB1-0700";
shiftList.appendChild(shiftDt);
shiftList.appendChild(shiftDd);
editDoc.doc.body.appendChild(shiftList);
const editApi = load(editDoc.doc, false);
assert.equal(editApi.shiftDays("DB1-0700"), "(W-Sat)");
assert.equal(editApi.shiftDays("PT101"), "(Sat-Sun)");
assert.equal(editApi.shiftDays("NOPE"), "");
assert.equal(editApi.bucketText("[100]", "ignored"), "BB / TOT");
editApi.annotateShifts(editDoc.doc);
assert.equal(text(shiftDd.textContent), "(W-Sat) DB1-0700");
function auditCells(doc, values) {
  const tr = doc.createElement("tr");
  values.forEach((value) => {
    const td = doc.createElement("td");
    td.textContent = value;
    tr.appendChild(td);
  });
  return tr;
}
const audits = editApi.auditsFromRowList([
  auditCells(editDoc.doc, ["", "", "", "2026/12/10 07:24:18 CST", "x CST", "[200]", "Pack", "alice", "2026/12/10 09:00:00 CST"]),
  auditCells(editDoc.doc, ["", "", "", "2026/12/10 07:24:18 CST", "x CST", "[100]", "TOT", "bob", "2026/12/10 08:00:00 CST"]),
]);
assert.equal(audits[0].editedTime, "2026/12/10 07:24:18");
assert.equal(audits[0].editor, "alice");
editApi.condenseTable(editDoc.table);
editApi.paintEdits(editDoc.doc, audits);
const editKeeper = editDoc.table.querySelectorAll("tr").find((tr) => text(tr.children[0].textContent).indexOf("One") !== -1);
assert.equal(text(editKeeper.querySelector(".fclm-edit-editor").textContent), "alice");
assert.equal(text(editKeeper.querySelector(".fclm-edit-before").textContent), "BB / TOT");
const editSelect = editKeeper.querySelector("select.fclm-edit-when");
assert.equal(editSelect.children.length, 2);
editSelect.value = "1";
editSelect.listeners.change.forEach((fn) => fn());
assert.equal(text(editKeeper.querySelector(".fclm-edit-editor").textContent), "bob");
assert.equal(text(editKeeper.querySelector(".fclm-edit-before").textContent), "Original");

console.log("fclm condense direct rows tests passed");
