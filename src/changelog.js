/* AdCuck - changelog.
 *
 * SINGLE SOURCE OF TRUTH for the version number. The top entry's version must
 * match manifest.json; test/e2e.mjs fails the build if it doesn't, so bumping
 * is not something that can be forgotten.
 *
 * Writing entries - keep to these three rules, they are why it stays readable:
 *   1. One short line per change. Three lines per version at most.
 *   2. Say what you would notice, not what the code does.
 *      "Fixed YouTube loading slowly", never "replaced the quadratic scan".
 *   3. No file names, no technical terms, no other products' version numbers.
 *
 * Newest first. Third digit for a fix, second for anything new or changed.
 *
 * Not every release earns a line. Ten fixes chasing one fault is one thing
 * that got fixed as far as anyone reading this is concerned, and a list of
 * every wrong turn on the way there is not a changelog, it is a diary. Keep
 * what someone would want to know; drop the rest.
 */
var CHANGELOG = [
  {
    version: "1.16.1",
    date: "5 Sep 2026",
    changes: [
      "Fixed videos stopping shortly after they start."
    ]
  },
  {
    version: "1.16.0",
    date: "5 Sep 2026",
    changes: [
      "What's new now scrolls and shows every release.",
      "Tidied the list down to the changes worth reading.",
      "The scrollbar matches the rest of the panel."
    ]
  },
  {
    version: "1.15.0",
    date: "5 Sep 2026",
    changes: [
      "Ads that slip through are cut off almost instantly now.",
      "No more half-second blip at the start of a video."
    ]
  },
  {
    version: "1.14.0",
    date: "5 Sep 2026",
    changes: [
      "Fixed videos stopping with an error a few seconds in."
    ]
  },
  {
    version: "1.9.4",
    date: "30 Aug 2026",
    changes: [
      "New Copy report button for when a video will not play."
    ]
  },
  {
    version: "1.9.1",
    date: "29 Aug 2026",
    changes: [
      "Skip settings are never changed by filter updates."
    ]
  },
  {
    version: "1.9.0",
    date: "29 Aug 2026",
    changes: [
      "Choose which kinds of sponsor bits get skipped.",
      "Can jump straight to the best bit of a video."
    ]
  },
  {
    version: "1.8.0",
    date: "29 Aug 2026",
    changes: [
      "Can now skip sponsor bits inside videos.",
      "Off until you switch it on in the popup."
    ]
  },
  {
    version: "1.7.0",
    date: "29 Aug 2026",
    changes: [
      "Filters now update themselves in the background.",
      "Added a Check now button next to the filter version."
    ]
  },
  {
    version: "1.6.0",
    date: "29 Aug 2026",
    changes: [
      "Asks YouTube for a copy of the video with no ads.",
      "Videos that used to wait now start straight away."
    ]
  },
  {
    version: "1.1.0",
    date: "29 Aug 2026",
    changes: [
      "Skips the \u201cExperiencing interruptions?\u201d delay.",
      "Removes YouTube's anti-adblock popup."
    ]
  },
  {
    version: "1.0.0",
    date: "29 Aug 2026",
    changes: ["First release."]
  }
];

if (typeof globalThis !== "undefined") globalThis.CHANGELOG = CHANGELOG;
