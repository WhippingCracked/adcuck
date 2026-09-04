#!/usr/bin/env node
/* Work out why a video will not play.
 *
 *   node tools/diagnose.mjs https://www.youtube.com/watch?v=...
 *
 * Opens the same video three times in a row, with a different part of the
 * extension switched off each time, and writes down what happened.
 *
 *   1. everything on          - how it behaves normally
 *   2. ad-free request off    - the part that asks YouTube for a copy with
 *                              no ads in it, which is the usual suspect when
 *                              there is sound but no picture
 *   3. extension paused       - the control. If it is still broken here, the
 *                              extension is not what is breaking it.
 *
 * The point is to stop guessing. Whichever run plays properly tells us which
 * part is at fault, and the report has enough detail to fix it rather than
 * try something else and ask again.
 *
 * It writes feed/diagnosis.txt, which is meant to be pasted to me whole.
 * Nothing personal goes in it: the video id, what the player did, and the
 * extension's own log lines.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "feed", "diagnosis.txt");

const given = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const URL_TO_TEST = given[0] || "https://www.youtube.com/watch?v=mehJEqGjFAQ";

/* How long to let each attempt run. A pre-roll plus a slow start needs more
 * than a moment, and cutting it short would report a stall that was only
 * ever a wait. */
const WATCH_MS = 15000;

const MODES = [
  { key: "normal", label: "1. Everything on", settings: { enabled: true, adFree: true } },
  { key: "noadfree", label: "2. Ad-free request off", settings: { enabled: true, adFree: false } },
  { key: "paused", label: "3. Extension paused", settings: { enabled: false, adFree: true } }
];

const onConsent = (page) => /consent\.|\/consent/.test(page.url());

async function clearCookieWall(page) {
  if (!onConsent(page)) return true;
  for (const name of [/^Reject all$/i, /^Reject$/i, /^Decline$/i]) {
    try {
      const b = page.getByRole("button", { name }).first();
      if (await b.isVisible({ timeout: 1500 })) {
        await b.click();
        await page.waitForLoadState("domcontentloaded", { timeout: 15000 });
        return !onConsent(page);
      }
    } catch (e) {
      /* not this variant of the page */
    }
  }
  return false;
}

/* Everything worth knowing, read from inside the page. */
function inspect() {
  const player =
    document.querySelector("#movie_player") ||
    document.querySelector(".html5-video-player");
  const video = document.querySelector("video");
  const ds = document.documentElement.dataset;

  const errorText = (() => {
    const box = document.querySelector(".ytp-error, .ytp-error-content-wrap, #error-screen");
    const t = box ? (box.textContent || "").trim() : "";
    return t.slice(0, 200);
  })();

  return {
    hasPlayer: !!player,
    playerClasses: player ? (player.className || "").slice(0, 200) : "",
    hasVideo: !!video,
    /* The three numbers that say whether a picture exists. */
    width: video ? video.videoWidth : null,
    height: video ? video.videoHeight : null,
    currentTime: video ? Number(video.currentTime.toFixed(1)) : null,
    paused: video ? video.paused : null,
    readyState: video ? video.readyState : null,
    mediaError: video && video.error ? video.error.code + " " + (video.error.message || "") : "",
    errorText,
    /* Did the ad-free swap happen, and did the extension notice trouble? */
    /* Set by adfree.js only when it really served a substitute. Reading
     * ytInitialPlayerResponse instead was useless: on a fresh page load that
     * comes from the HTML, which no fetch ever touches. */
    swapped: ds.cbSwapped === "yes",
    playability:
      ((window.ytInitialPlayerResponse || {}).playabilityStatus || {}).status || "?",
    reason: ((window.ytInitialPlayerResponse || {}).playabilityStatus || {}).reason || "",
    adsLeftInResponse: [
      "adPlacements", "playerAds", "adSlots", "adBreakHeartbeatParams"
    ].filter((k) => (window.ytInitialPlayerResponse || {})[k] !== undefined),
    state: {
      cbState: ds.cbState || "(unset)",
      cbAdFree: ds.cbAdFree || "(unset)",
      cbCss: ds.cbCss || "(not reported)",
      cbUnhid: ds.cbUnhid || "",
      cbFeed: ds.cbFeed || ""
    }
  };
}

function verdict(r) {
  if (!r.hasVideo) return "NO PLAYER AT ALL";
  if (r.errorText) return "ERROR ON SCREEN";
  if (r.width > 0 && r.currentTime > 1) return "PLAYED FINE";
  if (r.currentTime > 1 && r.width === 0) return "SOUND BUT NO PICTURE";
  if (r.currentTime <= 1) return "NEVER STARTED";
  return "UNCLEAR";
}

/* ---------------------------------------------------------------------- */

const browser = await chromium.launchPersistentContext(
  fs.mkdtempSync(path.join(process.env.TEMP || "/tmp", "cb-diag-")),
  {
    headless: false,
    args: [
      `--disable-extensions-except=${ROOT}`,
      `--load-extension=${ROOT}`,
      /* Chrome 137 turned --load-extension off by default. Without this the
       * browser starts with no extension and every run looks identical. */
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      "--no-sandbox",
      "--no-first-run",
      "--autoplay-policy=no-user-gesture-required",
      "--mute-audio"
    ]
  }
);

const lines = [];
const say = (s) => { lines.push(s); console.log(s); };

say("AdCuck diagnosis");
say("================");
say("video: " + URL_TO_TEST);
say("when:  " + new Date().toISOString());

/* The extension's own log lines only appear when diagnostics are on. */
let sw = browser.serviceWorkers()[0];
if (!sw) sw = await browser.waitForEvent("serviceworker", { timeout: 20000 }).catch(() => null);
if (!sw) {
  say("");
  say("The extension did not load. Nothing below will mean anything.");
  say("Check that this folder still has manifest.json in it.");
} else {
  await sw.evaluate(() => chrome.storage.sync.set({ diagnostics: true }));
}

const version = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).version;
const filters = new Function(
  "var globalThis = {};" +
    fs.readFileSync(path.join(ROOT, "src/filters/filters.js"), "utf8") +
    "\nreturn CB_FILTERS;"
)();
say("version: " + version + "   filters: " + filters.hide.length +
    " to hide, " + filters.response.adMarkers.length + " field names");

const results = {};
/* If the extension never attached, nothing below is about AdCuck at all. */
let notRunning = false;

for (const mode of MODES) {
  say("");
  say("-".repeat(56));
  say(mode.label);
  say("-".repeat(56));

  if (sw) {
    await sw.evaluate((s) => chrome.storage.sync.set(s), mode.settings);
    await new Promise((r) => setTimeout(r, 800));
  }

  const page = await browser.newPage();
  const logs = [];
  page.on("console", (m) => {
    const t = m.text();
    if (/AdCuck/i.test(t) || m.type() === "error") logs.push(m.type() + ": " + t.slice(0, 200));
  });
  page.on("pageerror", (e) => logs.push("pageerror: " + String(e.message).slice(0, 200)));

  let r = null;
  let clicked = null;
  let clickedUrl = "";
  try {
    await page.goto(URL_TO_TEST, { waitUntil: "domcontentloaded", timeout: 45000 });
    if (!(await clearCookieWall(page))) {
      say("  stuck on the cookie page - could not test this one");
      await page.close();
      continue;
    }
    /* Ask it to play, the way a person would. */
    await page.waitForTimeout(3000);
    await page.evaluate(() => {
      const v = document.querySelector("video");
      if (v && v.paused) v.play().catch(() => {});
    });
    await page.waitForTimeout(WATCH_MS);
    r = await page.evaluate(inspect);

    /* Now watch a video the way people actually do: by clicking one.
     *
     * This matters more than it sounds. Typing an address loads the page
     * fresh, and YouTube puts the video details straight into the HTML - so
     * the ad-free swap, which only touches later requests, never runs at all.
     * Clicking through inside YouTube is the ONLY path where it runs, which
     * makes it the only path where it can go wrong. A report that skipped it
     * was testing three copies of the same thing. */
    try {
      const went = await page.evaluate(async () => {
        const link = [...document.querySelectorAll('a#thumbnail[href*="/watch"], a.ytd-compact-video-renderer[href*="/watch"]')]
          .find((a) => a.href && !a.href.includes("list="));
        if (!link) return null;
        link.click();
        return link.href;
      });
      if (went) {
        await page.waitForTimeout(WATCH_MS);
        clicked = await page.evaluate(inspect);
        clickedUrl = went;
      }
    } catch (e) {
      /* the related list was not there; the direct result still stands */
    }
  } catch (e) {
    say("  the page failed to load: " + e.message);
  }

  if (r) {
    results[mode.key] = verdict(r);
    if (r.state.cbState === "(unset)" && /youtube\.com/.test(URL_TO_TEST)) notRunning = true;
    say("  RESULT: " + verdict(r));
    say("");
    say("  picture size:   " + r.width + " x " + r.height);
    say("  played to:      " + r.currentTime + "s   (paused: " + r.paused +
        ", readyState " + r.readyState + ")");
    if (r.mediaError) say("  media error:    " + r.mediaError);
    if (r.errorText) say("  on screen:      " + r.errorText);
    say("  ad-free copy used: " + (r.swapped ? "YES" : "no"));
    say("  playable:       " + r.playability + (r.reason ? " - " + r.reason : ""));
    say("  ads left in it: " + (r.adsLeftInResponse.join(", ") || "none"));
    say("  extension says: state=" + r.state.cbState + " adFree=" + r.state.cbAdFree +
        " filters applied=" + r.state.cbCss);
    if (r.state.cbUnhid) say("  filters thrown out for hiding the player: " + r.state.cbUnhid);
    if (r.state.cbFeed) say("  feed: " + r.state.cbFeed);
    say("  player classes: " + r.playerClasses);
  }

  if (clicked) {
    say("");
    say("  THEN CLICKED THROUGH TO THE NEXT VIDEO");
    say("  (this is the only way the ad-free swap ever runs)");
    say("  " + clickedUrl);
    say("  RESULT: " + verdict(clicked));
    say("  picture size:   " + clicked.width + " x " + clicked.height);
    say("  played to:      " + clicked.currentTime + "s");
    say("  ad-free copy used: " + (clicked.swapped ? "YES" : "no"));
    if (clicked.errorText) say("  on screen:      " + clicked.errorText);
    if (clicked.mediaError) say("  media error:    " + clicked.mediaError);
    results[mode.key + "_clicked"] = verdict(clicked);
  } else {
    say("");
    say("  could not find a video to click through to");
  }

  if (logs.length) {
    say("");
    say("  messages:");
    for (const l of logs.slice(0, 25)) say("    " + l);
  } else {
    say("");
    say("  messages: none");
  }

  await page.close();
}

await browser.close();

/* ---------------------------------------------------------------------- */

say("");
say("=".repeat(56));
say("WHAT THIS MEANS");
say("=".repeat(56));

/* The clicked-through run is the one that matters, because it is the only
 * one where the ad-free swap runs. Fall back to the direct one if there was
 * no video to click. */
const n = results.normal_clicked || results.normal;
const a = results.noadfree_clicked || results.noadfree;
const p = results.paused_clicked || results.paused;

if (notRunning) {
  say("The extension never ran on that page.");
  say("Everything above is just YouTube on its own, so it cannot tell us");
  say("anything about AdCuck. Check the link is a youtube.com address.");
} else if (n === "PLAYED FINE") {
  say("It played fine with everything on, so the problem did not happen");
  say("this time. Try again on a video you know is broken.");
} else if (p !== "PLAYED FINE") {
  say("It was broken even with the extension paused, so the extension is");
  say("not what is breaking it. Something else is going on.");
} else if (a === "PLAYED FINE") {
  say("Turning OFF the ad-free request fixed it.");
  say("So the part asking YouTube for an ad-free copy is the problem.");
  say("You can switch that off yourself in the popup for now:");
  say('   "Ask for videos without ads"');
} else {
  say("Still broken with the ad-free request off, but fine with the whole");
  say("extension paused. So it is one of the other parts - most likely a");
  say("filter hiding something it should not, or a field being stripped");
  say("that the player needed.");
}

say("");
say("Send this whole file to Claude.");

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.log("\nwrote " + path.relative(ROOT, OUT));
