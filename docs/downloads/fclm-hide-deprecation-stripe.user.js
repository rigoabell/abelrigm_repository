// ==UserScript==
// @name         FCLM Hide Deprecation Stripe (abelrigm)
// @namespace    https://github.com/rigoabell/abelrigm_repository
// @version      1.0.0
// @description  Remove the FCLM stripe that says to bookmark a regional endpoint before fclm-portal.amazon.com is deprecated.
// @author       abelrigm
// @match        *://fclm-portal.amazon.com/*
// @match        *://*.fclm-portal.amazon.com/*
// @match        *://fclm-portal-iad.iad.proxy.amazon.com/*
// @match        *://fclm-portal-dub.dub.proxy.amazon.com/*
// @match        *://fclm-portal-nrt.nrt.proxy.amazon.com/*
// @match        *://*.proxy.amazon.com/*
// @updateURL    https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/fclm-hide-deprecation-stripe.user.js
// @downloadURL  https://raw.githubusercontent.com/rigoabell/abelrigm_repository/main/docs/downloads/fclm-hide-deprecation-stripe.user.js
// @icon         https://fclm-portal.amazon.com/resources/images/icon.jpg
// @run-at       document-start
// @grant        GM_addStyle
// ==/UserScript==

(function () {
  'use strict';

  var STRIPE = 'div.is-it-down-stripe';
  var STYLE_ID = 'fclm-hide-deprecation-stripe';
  var PHRASE = /bookmark your regional endpoint/i;
  var HOST = /fclm-portal\.amazon\.com/i;
  var DEPRECATED = /deprecated/i;
  var started = false;

  function hideCss() {
    return (
      'div.is-it-down-stripe.level-one,div.is-it-down-stripe{' +
      'display:none!important;visibility:hidden!important;height:0!important;' +
      'max-height:0!important;margin:0!important;padding:0!important;' +
      'border:0!important;overflow:hidden!important;pointer-events:none!important;}'
    );
  }

  function injectStyle() {
    var css = hideCss();
    if (typeof GM_addStyle === 'function') {
      try { GM_addStyle(css); } catch (err) { /* style tag below */ }
    }
    if (document.getElementById(STYLE_ID)) return;
    var root = document.documentElement || document.head;
    if (!root) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    root.appendChild(style);
  }

  function mentionsDeprecation(el) {
    var text = el.textContent || '';
    return text.length <= 2000 && PHRASE.test(text) && HOST.test(text) && DEPRECATED.test(text);
  }

  function isTextBanner(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (!mentionsDeprecation(el)) return false;
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (kid.matches && kid.matches(STRIPE)) return false;
      if (mentionsDeprecation(kid)) return false;
    }
    var tag = el.tagName;
    return tag === 'DIV' || tag === 'SECTION' || tag === 'ASIDE' || tag === 'HEADER';
  }

  function isTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (el.matches && el.matches(STRIPE)) return true;
    return isTextBanner(el);
  }

  function removeMatches(root) {
    if (!root || !root.querySelectorAll) return;
    var stripes = root.querySelectorAll(STRIPE);
    for (var i = stripes.length - 1; i >= 0; i--) stripes[i].remove();
    var blocks = root.querySelectorAll('div, section, aside, header');
    for (var j = blocks.length - 1; j >= 0; j--) {
      if (isTextBanner(blocks[j])) blocks[j].remove();
    }
  }

  function scrub(node) {
    if (!node || node.nodeType !== 1) return;
    if (node === document.body || node === document.documentElement) {
      removeMatches(node);
      return;
    }
    if (isTarget(node)) {
      node.remove();
      return;
    }
    removeMatches(node);
  }

  function start() {
    if (started) return;
    var watch = document.documentElement;
    if (!watch) return;
    started = true;
    injectStyle();
    scrub(watch);

    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var mutation = mutations[i];
        if (mutation.type === 'childList') {
          var added = mutation.addedNodes;
          for (var j = 0; j < added.length; j++) scrub(added[j]);
        } else if (mutation.target) {
          var target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
          if (isTarget(target)) target.remove();
        }
      }
    });

    observer.observe(watch, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
      characterData: true
    });
  }

  injectStyle();
  if (document.documentElement) start();
  else {
    var wait = new MutationObserver(function () {
      if (!document.documentElement) return;
      wait.disconnect();
      start();
    });
    wait.observe(document, { childList: true });
  }
})();
