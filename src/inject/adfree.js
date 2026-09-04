/* AdCuck - ad-free source request.
 *
 * WHY THIS EXISTS
 *
 * Deleting ads from the player response turned out to be the cause of the
 * slow start, not the cure. Videos *with* ads took ~12s; videos with no ads
 * started instantly. The player arms its ad module from the response, and if
 * the ad it was promised then vanishes, it sits waiting for something that
 * will never arrive. The 12 seconds was a timeout.
 *
 * So instead of removing the ad after the fact, ask YouTube for a copy of the
 * video that never had one. The embedded-player client returns a response
 * with no ad placements, so the ad module never arms and there is nothing to
 * wait for.
 *
 * WHY THE EMBEDDED CLIENT SPECIFICALLY
 *
 * The Android and iOS clients also come back ad-free, but their playback URLs
 * require a PO Token, and tokens cannot be reused across platforms - the page
 * cannot mint one, so those URLs would simply 403 and the video would not
 * play at all. Web Embedded needs no token for the player request and stays
 * inside the web family, so the URLs remain playable by the player already on
 * the page.
 *
 * HOW IT FAILS
 *
 * Every unhappy path falls back to YouTube's original request: an unreadable
 * body, a context we do not recognise, a substitute that is not playable
 * (age-restricted and members-only videos are the expected cases). If
 * playback errors anyway, it switches itself off for the tab and reloads once
 * so the viewer gets a working video rather than a dead player.
 */
(function () {
  "use strict";

  var ATTR = "cbAdFree";
  var STATE_ATTR = "cbState";
  var DIAG_ATTR = "cbDiag";
  var CLIENT = "WEB_EMBEDDED_PLAYER";
  var EVT_FAIL = "__cb_adfree_fail";
  var RETRY_KEY = "__cb_adfree_retry";

  var nativeFetch = window.fetch;
  if (typeof nativeFetch !== "function") return;

  var nativeParse = JSON.parse; // captured before interceptor.js patches it
  var disabled = false;

  function videoId() {
    try {
      return new URL(location.href).searchParams.get("v") || "";
    } catch (e) {
      return "";
    }
  }

  /* Videos this substitute has already failed on, for the life of the tab. */
  function knownBad(id) {
    if (!id) return false;
    try {
      return !!sessionStorage.getItem(RETRY_KEY + id);
    } catch (e) {
      return false;
    }
  }

  function on() {
    if (disabled) return false;
    /* THE FALLBACK USED TO DO NOTHING.
     *
     * On a playback failure it set a flag and reloaded - but the flag was only
     * ever read to stop a second reload, never to stop the swap. So the page
     * came back, swapped the request again, failed again, and then declined to
     * reload because it had "already retried". The result was a video stuck on
     * "Something went wrong" with the sound still going, and an extension that
     * believed it had recovered.
     *
     * Checking it here is what makes standing down actually stand down. */
    if (knownBad(videoId())) return false;
    try {
      var ds = document.documentElement.dataset;
      return ds[STATE_ATTR] !== "off" && ds[ATTR] !== "off";
    } catch (e) {
      return false;
    }
  }

  function log() {
    try {
      if (document.documentElement.dataset[DIAG_ATTR] !== "on") return;
      console.info.apply(console, ["%c[AdCuck]",
        "color:#0E6E64;font-weight:bold"].concat([].slice.call(arguments)));
    } catch (e) {
      /* no-op */
    }
  }

  function isPlayerRequest(url) {
    return (
      typeof url === "string" &&
      url.indexOf("/youtubei/v1/player") !== -1 &&
      url.indexOf("/ad_break") === -1 &&
      url.indexOf("/heartbeat") === -1
    );
  }

  function readBody(input, init) {
    if (init && typeof init.body === "string") {
      return Promise.resolve(init.body);
    }
    if (input && typeof input === "object" && typeof input.clone === "function") {
      try {
        return input.clone().text();
      } catch (e) {
        return Promise.resolve(null);
      }
    }
    return Promise.resolve(null);
  }

  /* Take YouTube's own outgoing request and change only the client identity.
   * Deriving the context from the live request rather than hardcoding one
   * means the client version, session parameters and visitor data are always
   * whatever the page is currently using - nothing here goes stale. */
  function asEmbedded(body) {
    var obj;
    try {
      obj = nativeParse(body);
    } catch (e) {
      return null;
    }
    if (!obj || !obj.context || !obj.context.client || !obj.videoId) return null;

    obj.context.client.clientName = CLIENT;
    obj.context.client.clientScreen = "EMBED";
    obj.thirdParty = { embedUrl: "https://www.youtube.com/" };
    try {
      return JSON.stringify(obj);
    } catch (e) {
      return null;
    }
  }

  function usable(raw) {
    var data;
    try {
      data = nativeParse(raw);
    } catch (e) {
      return null;
    }
    if (!data || typeof data !== "object") return null;
    var ps = data.playabilityStatus;
    /* No streaming data means nothing to play; a status other than OK means
     * this client is not allowed to (age gates, members-only). Both are
     * ordinary and both fall back. */
    if (!ps || ps.status !== "OK" || !data.streamingData) return null;
    return data;
  }

  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || "";
    if (!on() || !isPlayerRequest(url)) {
      return nativeFetch.apply(this, arguments);
    }

    var self = this;
    var args = arguments;
    var original = function () {
      return nativeFetch.apply(self, args);
    };

    return readBody(input, init)
      .then(function (body) {
        if (!body) return original();

        var swapped = asEmbedded(body);
        if (!swapped) return original();

        var headers = (init && init.headers) || { "content-type": "application/json" };
        return nativeFetch
          .call(self, url, {
            method: "POST",
            headers: headers,
            body: swapped,
            credentials: (init && init.credentials) || "same-origin"
          })
          .then(function (res) {
            if (!res || !res.ok) return original();
            return res.text().then(function (raw) {
              var data = usable(raw);
              if (!data) {
                log("embedded copy not playable; using YouTube's own response");
                return original();
              }
              if (raw.indexOf('"adPlacements"') !== -1) {
                /* Worth knowing: the whole point of this path is a response
                 * that never had ads in it. */
                log("embedded copy still carried ads");
              } else {
                log("served an ad-free copy of the video");
                /* Leave a mark that this actually happened.
                 *
                 * There was no way to tell from outside whether the swap had
                 * run. A diagnosis report guessed by looking at
                 * ytInitialPlayerResponse - but on a fresh page load that
                 * comes from the HTML, not from a fetch, so the swap does not
                 * touch it and the report said "no swap" every single time,
                 * including when it had swapped. */
                try {
                  document.documentElement.dataset.cbSwapped = "yes";
                } catch (e) { /* no-op */ }
              }
              return new Response(raw, {
                status: 200,
                statusText: "OK",
                headers: { "content-type": "application/json; charset=UTF-8" }
              });
            });
          })
          .catch(function () {
            return original();
          });
      })
      .catch(function () {
        return original();
      });
  };

  /* If the substitute plays badly anyway, stop using it and reload once so the
   * viewer ends up with a working video instead of a broken one. Guarded per
   * video id so it can never loop. */
  document.addEventListener(EVT_FAIL, function () {
    var id = videoId();

    /* If we were not swapping for this video, the failure is not ours to fix.
     * Reloading would only take the viewer round the same loop again. */
    var wasOurs = !knownBad(id) && !disabled;

    disabled = true;
    window.fetch = nativeFetch;

    try {
      if (id) sessionStorage.setItem(RETRY_KEY + id, "1");
    } catch (e) {
      /* storage unavailable - the in-memory `disabled` flag still holds for
       * this page, it just will not survive the reload. */
    }

    if (!wasOurs) {
      log("playback failed with the ad-free copy already off; leaving it alone");
      return;
    }

    log("playback failed on the ad-free copy; falling back to YouTube's own");
    try {
      location.reload();
    } catch (e) {
      /* no-op */
    }
  });
})();
