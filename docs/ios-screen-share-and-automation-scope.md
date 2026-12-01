# iOS screen sharing and app automation: scope (#473)

Scope only. It does not commit to a build. The platform facts below come from current knowledge of Apple, LiveKit and WebKit documentation and were not tested on a device; each has a check under "Verify before building".

## What the founder wants
1. Share the screen from iPhone Safari or an iOS app into a live call, so the agent sees it (the desktop case is #472).
2. Let the agent use other apps or run automations (Safari extension, Shortcuts, native shell).

## Screen sharing: the routes

| Route | What it shares | Limits |
|---|---|---|
| **Web page in Safari** (`getDisplayMedia`) | A tab or screen, when the browser supports it | iPhone Safari has not offered `getDisplayMedia`; iPadOS support is the open check in #472. The UI already hides the Share button and says why where the API is missing. Nothing to build; it follows Apple |
| **PWA (Add to Home Screen)** | Same engine as Safari | Same API gap. No background capture |
| **Native shell with a ReplayKit broadcast extension** | The whole device screen, over other apps | Needs an iOS app with a Broadcast Upload Extension (a separate process with a ~50 MB memory cap), App Groups to hand frames to the app, and signing (check whether a free personal team suffices for a sideloaded test; the App Store needs the paid account and review). LiveKit's iOS SDK documents this route; the extension must publish into the same room |
| **In-app capture (`RPScreenRecorder`)** | Our own app only | Cannot see other apps. Useful only for "share what Osborn shows" |

### Browser-only options not yet explored (iPhone and iPad)
None of these is built or tested. They share what a person chooses to send, not a live full-screen feed, so they cost the user more steps than the native route; each is a stopgap until the ReplayKit build.

| Option | How it would work | Limits |
|---|---|---|
| **Screenshot or recording upload** | The user takes a screenshot or a screen recording with the OS, then attaches it in the chat (a file input, `accept="image/*,video/*"`). The attach flow already exists (see File Attachment Flow in CLAUDE.md) | Not live; one extra step per frame; video needs a frame-sampling step on the agent |
| **Shortcut that posts a screenshot** | An iOS Shortcut ("Take Screenshot", then "Get Contents of URL" POST) sends the frame to an agent endpoint on a Back Tap, Action Button or Siri trigger. It would need a per-user token and an upload route | New authenticated route; the user installs the shortcut; still one frame per trigger |
| **Share sheet to the chat** | A Shortcut or the native shell's Share Extension receives an image or URL from any app and opens the chat with it attached. Web Share Target (`share_target` in the manifest) is not supported by iOS Safari, so the web app alone cannot register | Needs the native shell or a Shortcut |
| **Camera pointed at another screen** | `getUserMedia` video of a second device's screen (a laptop beside the phone) | Low quality, not the phone's own screen; only helps a two-device setup |
| **Mirror to a Mac, share from there** | AirPlay or a USB QuickTime mirror shows the iPhone on a Mac; the desktop Share control (#472) then shares that window | Needs a Mac in the loop; manual; desktop only |
| **Third-party broadcast app into LiveKit Ingress** | An existing ReplayKit broadcast app (RTMP or WHIP out) publishes to a LiveKit Ingress endpoint that joins the room as a participant | A second app to install; the agent reads only screen-share tracks (`isScreenShareVideo` in `agent/src/screen-frame.ts`), so the Ingress must publish with the screen-share source (check the Ingress option); setup is not one-tap |
| **Safari `getDisplayMedia` on newer iPadOS** | Re-check on each release whether iPadOS or iPhone Safari exposes it; the Share control already appears wherever the API exists | The #472 iPad check settles this; nothing to build |

Rank by cost: the upload option is the only one that works today with no new route, so it is the first to offer on iPhone and iPad (the Share tooltip can point to it). A live route reuses the agent's screen-share reader (`agent/src/screen-frame.ts`, #472), which attaches the newest frame of any participant's screen-share track to the user's turn.

Recommendation: do nothing for Safari and the PWA until Apple ships the API. The native apps (Capacitor shell in `frontend/native/`, Expo app in `mobile/`) can add the broadcast extension later. It needs its own PR, a device to test on and, for the App Store, a paid account.

## App automation: the routes

| Route | Can do | Cannot do |
|---|---|---|
| **Safari Web Extension** | Read and click DOM in Safari pages the user opened; messages to the containing app | Other apps; screenshots; network or console; runs only while Safari shows the page (see the iOS rows in #441) |
| **Shortcuts / App Intents** | Run a named user shortcut or an intent our app exposes (open a URL, send a message, set a timer) from a URL scheme or an intent; the user approves each shortcut | Free-form control of another app's UI; reading its screen |
| **Native shell (our own app)** | Everything our app exposes, intents, notifications, share sheet | Driving other apps: iOS has no public API for it. The Accessibility APIs that allow it are not available to third-party apps |
| **Remote Mac or cloud device** | Full control of a device we own (Simulator, a cloud phone farm) | It is not the user's phone |

Recommendation: ship named Shortcuts and App Intents as "actions the agent can ask for", with approval on each one. They are the only route that reaches other apps, and Apple's rules keep the user in control. Do not promise "use any app on my phone": iOS does not permit it.

## Order
1. Keep the web and PWA behaviour as is (Share hidden, reason in the tooltip).
2. The Expo app in `mobile/` (`@livekit/react-native`) gets a ReplayKit broadcast extension (the founder accepted the paid account and review, see Decisions).
3. App Intents and Shortcuts as a small action set.
4. Safari extension only for logged-in web pages (#441 option D); it would overlap the in-app browser driver proposed in #441 with weaker control.

## Verify before building
- Whether iPadOS and iPhone Safari expose `getDisplayMedia` on the current iOS release (#472 iPad check).
- The broadcast extension's memory cap and the LiveKit iOS SDK's current broadcast guide.
- Whether App Intents can be started from our app by voice without opening the Shortcuts app.

## Decisions (founder, 2026-12-01)
- A paid Apple developer account and App Store review are acceptable for phone screen share: take the native route (step 2 above). Needs a device to test on, so it is its own PR.
- For browser automation (#441), neither the Chrome extension nor the mobile in-app driver goes first: scope the in-session browser tab first (depends on #602).

## Open questions for the founder
- Which actions should a Shortcut or App Intent cover first?
