/* AdCuck - the bridge between the extension and the page realm.
 *
 * The interceptor runs in the MAIN world, where chrome.storage does not exist.
 * This script runs in the isolated world at document_start and publishes state
 * onto <html> as data attributes, which the interceptor reads synchronously.
 *
 * The race this solves: chrome.storage is async, so reading it here would let
 * a frame or two of page script run before we know the user has paused
 * blocking. We mirror the flag into localStorage (synchronous) so the very
 * first read is already correct, then reconcile with chrome.storage.
 */
(function () {
  "use strict";

  var MIRROR_STATE = "__cb_state";
  var MIRROR_ALLOW = "__cb_allow";
  var MIRROR_DIAG = "__cb_diag";
  var MIRROR_CLAMP = "__cb_clamp";
  var MIRROR_VIDEO = "__cb_video";
  var MIRROR_ADFREE = "__cb_adfree";
  var MIRROR_FEEDADS = "__cb_feedads";
  var MIRROR_NOTICE = "__cb_notice";
  var EVT_BLOCKED = "__cb_blocked";
  var EVT_CHANNEL = "__cb_channel";

  var DEFAULTS = {
    enabled: true,
    allowlist: [],
    diagnostics: false,
    clamp: true,
    videoAds: true,
    adFree: true,
    feedAds: false,
    stripNotice: false,
    sponsorBlock: false,
    sponsorCategories: null,
    sponsorHighlight: false
  };
  var root = document.documentElement;
  var channel = { id: "", name: "" };
  var pending = 0;
  var pageBlocked = 0;
  var flushTimer = null;

  function readMirror(key, fallback) {
    try {
      var v = window.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (e) {
      return fallback; // storage partitioned or blocked; not fatal
    }
  }

  function writeMirror(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      /* no-op */
    }
  }

  // --- Seed synchronously, before the interceptor's first read. -----------
  root.dataset.cbState = readMirror(MIRROR_STATE, "on");
  root.dataset.cbAllow = readMirror(MIRROR_ALLOW, "");
  root.dataset.cbDiag = readMirror(MIRROR_DIAG, "off");
  root.dataset.cbClamp = readMirror(MIRROR_CLAMP, "off");
  root.dataset.cbVideo = readMirror(MIRROR_VIDEO, "on");
  root.dataset.cbAdFree = readMirror(MIRROR_ADFREE, "on");
  root.dataset.cbFeedAds = readMirror(MIRROR_FEEDADS, "off");
  root.dataset.cbStripNotice = readMirror(MIRROR_NOTICE, "off");

  function apply(state) {
    var next = state.enabled === false ? "off" : "on";
    root.dataset.cbState = next;
    writeMirror(MIRROR_STATE, next);

    var allow = Array.isArray(state.allowlist) ? state.allowlist.join(",") : "";
    root.dataset.cbAllow = allow;
    writeMirror(MIRROR_ALLOW, allow);

    var diag = state.diagnostics ? "on" : "off";
    root.dataset.cbDiag = diag;
    writeMirror(MIRROR_DIAG, diag);

    var clamp = state.clamp ? "on" : "off";
    root.dataset.cbClamp = clamp;
    writeMirror(MIRROR_CLAMP, clamp);

    var video = state.videoAds === false ? "off" : "on";
    root.dataset.cbVideo = video;
    writeMirror(MIRROR_VIDEO, video);

    var adFree = state.adFree === false ? "off" : "on";
    root.dataset.cbAdFree = adFree;
    writeMirror(MIRROR_ADFREE, adFree);

    var feedAds = state.feedAds === true ? "on" : "off";
    root.dataset.cbFeedAds = feedAds;
    writeMirror(MIRROR_FEEDADS, feedAds);

    var notice = state.stripNotice === true ? "on" : "off";
    root.dataset.cbStripNotice = notice;
    writeMirror(MIRROR_NOTICE, notice);

    document.dispatchEvent(
      new CustomEvent("__cb_sponsors", {
        detail: {
          enabled: next === "on" && state.sponsorBlock === true,
          highlight: state.sponsorHighlight === true
        }
      })
    );
    document.dispatchEvent(
      new CustomEvent("__cb_state", { detail: { enabled: next === "on" } })
    );
  }

  // --- Authoritative state from storage. ----------------------------------
  chrome.storage.sync.get(DEFAULTS, function (state) {
    if (chrome.runtime.lastError) return;
    apply(state);
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "sync") return;
    if (!changes.enabled && !changes.allowlist && !changes.diagnostics &&
        !changes.clamp && !changes.videoAds && !changes.adFree &&
        !changes.feedAds && !changes.stripNotice && !changes.sponsorBlock && !changes.sponsorCategories &&
        !changes.sponsorHighlight) return;
    chrome.storage.sync.get(DEFAULTS, function (state) {
      if (chrome.runtime.lastError) return;
      apply(state);
    });
  });

  /* Updated filters arrive from the service worker's feed. The bundled copy
   * in filters.js is what runs at document_start; this refines it a few
   * milliseconds later, which is soon enough for anything that matters. */
  /* ...but only if it is actually newer than what shipped.
   *
   * The feed exists to deliver filters added since this build. It must never
   * hand back filters from BEFORE it. That is not a hypothetical: between
   * adding filters locally and remembering to push them, the published list
   * is older than the bundled one - and a fresh install would quietly throw
   * away the good list for the stale one, with nothing said anywhere.
   *
   * editedAt is stamped into filters.js whenever the list is edited;
   * generatedAt is when the feed was built from it. A feed built from this
   * list, or a later one, is always the newer of the two. Both are ISO
   * strings, so ordering them is a plain comparison. If either is missing -
   * an older extension, a hand-edited list - fall back to trusting the feed,
   * which is the behaviour this replaces. */
  function feedIsNewer(stored, base) {
    if (!stored.generatedAt || !base.editedAt) return true;
    return String(stored.generatedAt) >= String(base.editedAt);
  }

  function publishFilters(stored) {
    if (!stored || !stored.cosmetic) return;
    var base = globalThis.CB_FILTERS;
    if (!base) return;
    if (!feedIsNewer(stored, base)) {
      try {
        document.documentElement.dataset.cbFeed = "older-than-bundled";
      } catch (e) {
        /* the readout is a convenience, not a job */
      }
      return;
    }
    var c = stored.cosmetic;
    if (c.hide && c.hide.length) base.hide = c.hide;
    if (c.remove && c.remove.length) base.remove = c.remove;
    if (c.enforcement) base.enforcement = c.enforcement;
    if (c.player) base.player = c.player;
    if (c.unlock) base.unlock = c.unlock;
    base.version = stored.version || base.version;

    document.dispatchEvent(new CustomEvent("__cb_filters", { detail: {} }));
    if (stored.player) {
      document.dispatchEvent(
        new CustomEvent("__cb_playercfg", { detail: stored.player })
      );
    }
  }

  chrome.storage.local.get({ filters: null }, function (r) {
    if (chrome.runtime.lastError) return;
    publishFilters(r.filters);
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== "local" || !changes.filters) return;
    publishFilters(changes.filters.newValue);
  });

  // --- Counters. Batched so we never hammer storage. -----------------------
  function flush() {
    flushTimer = null;
    if (!pending) return;
    var n = pending;
    pending = 0;
    try {
      chrome.runtime.sendMessage({ type: "cb:blocked", count: n }, function () {
        void chrome.runtime.lastError; // service worker asleep; drop it
      });
    } catch (e) {
      /* extension context invalidated on reload; harmless */
    }
  }

  function count(n) {
    pending += n;
    pageBlocked += n;
    if (!flushTimer) flushTimer = setTimeout(flush, 2000);
  }

  document.addEventListener(EVT_BLOCKED, function (e) {
    var n = e && e.detail && e.detail.count;
    if (typeof n === "number" && n > 0) count(n);
  });

  document.addEventListener("__cb_perf", function (e) {
    if (!e || !e.detail) return;
    try {
      chrome.runtime.sendMessage(
        { type: "cb:perf", ms: e.detail.ms, bytes: e.detail.bytes },
        function () { void chrome.runtime.lastError; }
      );
    } catch (err) {
      /* context invalidated on reload */
    }
  });

  document.addEventListener(EVT_CHANNEL, function (e) {
    if (e && e.detail && e.detail.id) channel = e.detail;
  });

  window.addEventListener("pagehide", flush);

  // Expose to the other content scripts in this isolated world.
  window.__cbCount = count;
  window.__cbPageBlocked = function () {
    return pageBlocked;
  };

  /* --- What is this page actually doing right now? ------------------------
   *
   * The report tool drives its own browser, signed out, on a fresh profile -
   * and it could not make the fault happen. Some faults only ever show up in
   * the browser they show up in. So the popup can ask the page directly, on
   * the broken video, in the real Chrome, at the moment it is broken.
   *
   * Everything here is about the player and this extension. No account
   * details, no history, no page text - just what the video is doing and what
   * AdCuck did to it. */
  function report() {
    var player =
      document.querySelector("#movie_player") ||
      document.querySelector(".html5-video-player");
    var video = document.querySelector("video");
    var ds = document.documentElement.dataset;

    /* Is an error box actually ON SCREEN?
     *
     * Four attempts at reading this by text all failed, in both directions.
     * A YouTube player carries the wording for every error it can ever show,
     * sitting there hidden on a perfectly healthy video - so searching the
     * text found errors that were not happening. Reading a narrower box
     * instead missed the one that was.
     *
     * Text cannot answer it. Size and visibility can: an error screen is a
     * large box, drawn over the video, with words in it. Look for that. */
    /* The player the video is actually in.
     *
     * A watch page holds several <ytd-player> elements - the miniplayer and
     * the inline preview each have one, empty and hidden. querySelector
     * returned the first, which was one of those, so the report read an empty
     * box and said "(nothing)" while the error filled the screen.
     *
     * Climb from the video instead: whichever player contains it is the one
     * being watched. */
    var playerBox =
      (video && video.closest && video.closest("ytd-player")) ||
      (player && player.closest && player.closest("ytd-player")) ||
      player ||
      document.querySelector("ytd-player");

    function seenText(el) {
      var st;
      try { st = getComputedStyle(el); } catch (e) { return ""; }
      if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") return "";
      var r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 30) return "";
      var t = (el.textContent || "").replace(/\s+/g, " ").trim();
      /* A container's text is every child's text run together; an error
       * message is short. */
      if (!t || t.length > 220) return "";
      return t;
    }

    var errText = "";
    var playerText = "";
    if (playerBox) {
      var ERR = /went wrong|error occurred|unavailable|playback id|try again later/i;
      var HARMLESS = /retrieving sharing information|restarting your device/i;
      var nodes = playerBox.querySelectorAll("div, span, p, yt-formatted-string");
      for (var ni = 0; ni < nodes.length && ni < 600 && !errText; ni++) {
        var txt = seenText(nodes[ni]);
        if (!txt || !ERR.test(txt) || HARMLESS.test(txt)) continue;
        errText = txt.slice(0, 160);
      }
      /* If it is not in the player, look wider before giving up. YouTube has
       * moved this screen once already. */
      if (!errText) {
        var wide = document.querySelectorAll("#error-screen, .ytp-error, ytd-watch-flexy div");
        for (var wi = 0; wi < wide.length && wi < 800 && !errText; wi++) {
          var wt = seenText(wide[wi]);
          if (!wt || !ERR.test(wt) || HARMLESS.test(wt)) continue;
          errText = wt.slice(0, 160);
        }
      }

      /* Whatever is visibly written across the player, for context.
       *
       * innerText, not textContent: textContent includes every hidden string
       * in the player, which is exactly the trap that made four earlier
       * versions of this report see errors that were not on screen. */
      playerText = (playerBox.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200);
    }

    var out = [];
    var add = function (k, v) { out.push(k + ": " + v); };

    /* Say straight away whether this report caught anything. Reports kept
     * arriving from videos that were working, which is easy to do when the
     * fault comes and goes and nothing says which kind you just made. */
    var looks = "NOT A VIDEO PAGE";
    if (video) {
      if (errText) looks = "BROKEN - error on screen";
      else if (video.error) looks = "BROKEN - the video errored";
      else if (video.currentTime > 2 && video.videoWidth === 0) looks = "BROKEN - sound but no picture";
      else if (video.videoWidth > 0 && video.currentTime > 1) looks = "FINE - this one is playing properly";
      else if (video.currentTime <= 1) looks = "NOT STARTED YET - wait a few seconds and try again";
    }

    add("looks", looks);
    add("page", location.pathname + (location.search || ""));

    /* Say plainly when this is not a video page. A report full of blanks
     * looks like a broken extension when it only means the wrong tab. */
    if (location.pathname !== "/watch") {
      add("NOTE", "this is not a video page - open the video that is broken," +
        " then click Copy report");
    }
    add("player found", !!player);
    if (video) {
      add("picture size", video.videoWidth + " x " + video.videoHeight);
      add("played to", Number(video.currentTime).toFixed(1) + "s");
      add("paused", video.paused);
      add("readyState", video.readyState);
      add("media error", video.error ? video.error.code : "none");
    } else {
      add("video element", "not found");
    }
    add("error on screen", errText || "none");
    add("what the player area says", playerText || "(nothing)");
    add("player boxes on the page", document.querySelectorAll("ytd-player").length);
    add("blocking", ds.cbState || "(unset)");
    add("ad-free request", ds.cbAdFree || "(unset)");
    add("ad-free copy used", ds.cbSwapped === "yes" ? "YES" : "no");
    add("filters applied", ds.cbCss || "(not reported)");
    if (ds.cbUnhid) add("filters thrown out for hiding the player", ds.cbUnhid);
    if (ds.cbFeed) add("feed", ds.cbFeed);
    /* Did YouTube refuse this play, and did we overrule it? */
    add("youtube blocked this play", ds.cbEnforced || "no");
    add("player classes", player ? (player.className || "").slice(0, 160) : "-");

    return out.join("\n");
  }

  // --- Answer the popup. ---------------------------------------------------
  chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
    if (msg && msg.type === "cb:report") {
      var text = "";
      try {
        text = report();
      } catch (e) {
        text = "could not read the page: " + e.message;
      }
      respond({ text: text });
      return true;
    }
    if (!msg || msg.type !== "cb:tabState") return;
    respond({
      host: location.hostname,
      isWatch: location.pathname === "/watch",
      channelId: channel.id,
      channelName: channel.name,
      pageBlocked: pageBlocked
    });
    return true;
  });
})();
