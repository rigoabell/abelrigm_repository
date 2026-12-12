"use strict";
// Client-side "soft gate" for the Admin page on a PUBLIC static site.
// This is obfuscation, not security: everything here is visible in page source.
// Keep nothing sensitive on this page.
(function () {
  var S = window.SITE || {};
  var form = document.getElementById("admin-form");
  if (!form) return;
  var input = document.getElementById("admin-pass");
  var errEl = document.getElementById("admin-error");
  var gate = document.getElementById("admin-gate");
  var panel = document.getElementById("admin-panel");

  async function sha256hex(str) {
    var buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(function (b) {
      return b.toString(16).padStart(2, "0");
    }).join("");
  }

  function initPanel() {
    document.querySelectorAll("[data-admin-link]").forEach(function (a) {
      var kind = a.getAttribute("data-admin-link");
      var base = S.repoUrl || "";
      var map = {
        repo: base,
        actions: base + "/actions",
        pages: base + "/settings/pages",
        readme: base + "/edit/main/README.md",
        newissue: base + "/issues/new",
        deployments: base + "/deployments",
        pageslive: S.pagesUrl,
      };
      if (map[kind]) a.href = map[kind];
    });
    var notes = document.getElementById("admin-notes");
    if (notes) {
      notes.value = localStorage.getItem("admin_notes") || "";
      notes.addEventListener("input", function () {
        localStorage.setItem("admin_notes", notes.value);
        var s = document.getElementById("notes-status");
        if (s) { s.textContent = "Saved locally"; setTimeout(function () { s.textContent = ""; }, 1200); }
      });
    }
    initAccess();
  }

  var accessStarted = false;
  var accessBasePromise = null;
  var accessTimer = 0;

  function initAccess() {
    if (accessStarted) return;
    accessStarted = true;
    var accessForm = document.getElementById("access-form");
    var pass = document.getElementById("access-pass");
    var message = document.getElementById("access-message");
    var list = document.getElementById("access-list");
    var refresh = document.getElementById("access-refresh");
    if (!accessForm || !pass || !message || !list) return;

    function setMessage(text, isError) {
      message.textContent = text || "";
      message.classList.toggle("is-error", !!isError);
    }

    function savedPass() {
      return sessionStorage.getItem("access_admin_pass") || "";
    }

    async function service(path) {
      if (!accessBasePromise) {
        accessBasePromise = fetch("inventory/remote.json", { cache: "no-store" })
          .then(function (response) { return response.json(); })
          .then(function (data) {
            var url = data && data.uploadUrl ? String(data.uploadUrl).replace(/\/$/, "") : "";
            var parsed = null;
            try { parsed = new URL(url); } catch (error) { parsed = null; }
            if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
              throw new Error("The access service is not connected yet.");
            }
            return url;
          })
          .catch(function (error) {
            accessBasePromise = null;
            throw error;
          });
      }
      return accessBasePromise.then(function (base) { return base + path; });
    }

    async function call(method, path, body) {
      var url = await service(path);
      var response = await fetch(url, {
        method: method,
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + savedPass(),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      var data = {};
      try { data = await response.json(); } catch (error) { data = {}; }
      return { status: response.status, data: data };
    }

    function chicago(iso) {
      var ms = Date.parse(iso || "");
      if (!ms) return "";
      return new Date(ms).toLocaleString("en-US", {
        timeZone: "America/Chicago",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      });
    }

    function describe(row) {
      if (row.state === "pending") return "Asked " + chicago(row.requestedAt);
      if (row.state === "active") return "Granted until " + chicago(row.expiresAt);
      if (row.state === "denied") return "Denied " + chicago(row.decidedAt);
      return row.state;
    }

    function showLocked(text) {
      accessForm.hidden = false;
      list.hidden = true;
      if (refresh) refresh.hidden = true;
      setMessage(text || "", !!text);
    }

    function showOpen() {
      accessForm.hidden = true;
      if (refresh) refresh.hidden = false;
    }

    async function loadInbox() {
      try {
        var result = await call("GET", "/access/admin/inbox");
        if (result.status === 401) {
          sessionStorage.removeItem("access_admin_pass");
          showLocked("Incorrect passphrase.");
          return;
        }
        if (result.status === 503) {
          showLocked((result.data && result.data.error) || "Access grants are not connected yet.");
          return;
        }
        if (!result.data || result.data.error) {
          setMessage((result.data && result.data.error) || "The request list could not be loaded.", true);
          return;
        }
        showOpen();
        setMessage("");
        render(result.data);
      } catch (error) {
        setMessage(error && error.message ? error.message : "The access service could not be reached.", true);
      }
    }

    function render(data) {
      var requests = data && data.requests ? data.requests : [];
      list.hidden = false;
      list.textContent = "";
      if (!requests.length) {
        var empty = document.createElement("p");
        empty.className = "notes-hint";
        empty.textContent = "No requests right now.";
        list.appendChild(empty);
        return;
      }
      requests.forEach(function (row) {
        var item = document.createElement("div");
        item.className = "access-row";
        var copy = document.createElement("div");
        var title = document.createElement("strong");
        title.textContent = row.name + " · " + row.label;
        var detail = document.createElement("p");
        detail.textContent = describe(row);
        copy.append(title, detail);
        var actions = document.createElement("div");
        actions.className = "access-actions";
        if (row.state === "pending") {
          actions.append(actionButton("Grant 5 hours", "btn btn-primary btn-sm", "/access/admin/grant", row.id));
          actions.append(actionButton("Deny", "btn btn-outline btn-sm", "/access/admin/deny", row.id));
        } else if (row.state === "active") {
          actions.append(actionButton("Revoke", "btn btn-outline btn-sm", "/access/admin/revoke", row.id));
        }
        item.append(copy, actions);
        list.appendChild(item);
      });
    }

    function actionButton(label, className, path, id) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = className;
      button.textContent = label;
      button.addEventListener("click", async function () {
        button.disabled = true;
        try {
          var result = await call("POST", path, { id: id });
          if (result.status === 401) {
            sessionStorage.removeItem("access_admin_pass");
            showLocked("Incorrect passphrase.");
            return;
          }
          if (!result.data || result.data.error) {
            setMessage((result.data && result.data.error) || "That grant did not save.", true);
            return;
          }
          await loadInbox();
        } catch (error) {
          setMessage(error && error.message ? error.message : "That grant did not save.", true);
        } finally {
          button.disabled = false;
        }
      });
      return button;
    }

    accessForm.addEventListener("submit", async function (event) {
      event.preventDefault();
      sessionStorage.setItem("access_admin_pass", pass.value);
      pass.value = "";
      setMessage("Checking passphrase…");
      try {
        var result = await call("POST", "/access/admin/unlock");
        if (result.status === 401) {
          sessionStorage.removeItem("access_admin_pass");
          showLocked("Incorrect passphrase.");
          return;
        }
        if (result.status !== 200) {
          sessionStorage.removeItem("access_admin_pass");
          showLocked((result.data && result.data.error) || "Access grants are not connected yet.");
          return;
        }
        await loadInbox();
      } catch (error) {
        sessionStorage.removeItem("access_admin_pass");
        showLocked(error && error.message ? error.message : "The access service could not be reached.");
      }
    });

    if (refresh) refresh.addEventListener("click", function () { void loadInbox(); });
    if (savedPass()) {
      showOpen();
      void loadInbox();
    } else {
      showLocked("");
    }
    accessTimer = window.setInterval(function () {
      if (savedPass()) void loadInbox();
    }, 15000);
  }

  function unlock() {
    if (gate) gate.classList.add("hidden");
    if (panel) panel.classList.remove("hidden");
    initPanel();
  }

  if (sessionStorage.getItem("admin_ok") === "1") unlock();

  form.addEventListener("submit", async function (e) {
    e.preventDefault();
    if (errEl) errEl.textContent = "";
    try {
      var h = await sha256hex(input.value);
      if (h === S.adminHash) {
        sessionStorage.setItem("admin_ok", "1");
        input.value = "";
        unlock();
      } else if (errEl) {
        errEl.textContent = "Incorrect passphrase.";
        input.select();
      }
    } catch (err) {
      if (errEl) errEl.textContent = "This browser blocked the check (needs HTTPS / crypto).";
    }
  });

  var lock = document.getElementById("admin-lock");
  if (lock) lock.addEventListener("click", function () {
    sessionStorage.removeItem("admin_ok");
    sessionStorage.removeItem("access_admin_pass");
    if (accessTimer) window.clearInterval(accessTimer);
    location.reload();
  });
})();
