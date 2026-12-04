# Countdown

A big-screen countdown timer for iPad and iPhone. Plain web files: no App Store, no account.

## What it does

- Pick a preset (1, 2, 3, 5, 10, 15 or 20 minutes; Break has 5, 10, 15) or set 1 to 180 minutes with the buttons, and tap Start.

| Time | Standard | Ryan |
|---|---|---|
| 1:00 left | Whole screen turns yellow, no sound | Blade and screen edge glow yellow, no sound |
| 0:10 left | Screen blinks red and yellow, once a second | Blade and edge blink red; missile launch, then the device voice says "Ten seconds left, you have. Finish, you must." |
| 0:00 | Solid red screen, bold white count-up, one chime | Solid red edge, bold red count-up, laser cannon volley |
| +0:30 | Grammys-style play-off music, quiet to full volume by +1:00 | Space march, same swell |

**Break** (presets 5, 10, 15 minutes) is the third screen, for meeting breaks:

| Time | Break |
|---|---|
| More than 1:00 left | Calm dark blue screen |
| 1:00 left | Whole screen turns yellow, one loud chime |
| 0:00 | Solid red screen, bold white count-up, three loud chimes |
| +0:20, then every minute | Ding-dong, then a silly high voice: "Return to your seats" three times |

Break has no blink and no music. Each mode remembers its own last duration.

- Standard makes no sound before zero; Ryan's only sound before zero is the missile and spoken line at 0:10 (changed 2026-12-03).
- A timer set at 1:00 or less starts in the yellow stage.
- Tap the screen to show Pause and Reset. Reset needs two taps so a stray touch can't end the timer.
- Every sound is made in the page; there are no audio files. Ryan's sounds and march are original, with no Star Wars clips or music.
- Load my own track (Standard only): pick any music file on the device for the play-off. It is kept on that device. Use built-in switches back.

## Put it on the iPad or iPhone

Live at https://macdougall-builders.github.io/countdown-timer/ (GitHub Pages, from the `main` branch of macdougall-builders/countdown-timer). Open it once online; after that the app works offline.

1. Open the address in Safari.
2. Tap Share, then Add to Home Screen.
3. Open it from the Home Screen icon. It runs full screen.
4. Tap Sound check once and listen. Sound only starts after a tap, so always start the timer with a tap on Start.

## Settings to check on the device

- Volume up, and on an iPhone check the timer with the silent switch on (see below).
- If the line "Screen may sleep" shows at the bottom, set Settings, Display and Brightness, Auto-Lock to Never while you use it.

## Known limits

- Silent switch: on iOS 17 and later the app asks Safari for the playback audio session, so sounds play with the switch on. On older iOS it falls back to a silent looping audio element, which does the same job on most devices.
- If the screen locks or you switch apps, Safari pauses the page. The clock stays right when you come back, because it works from the end time, but a chime that was due while the screen was off is skipped, not played late.
- Keep the iPad on power for long sessions; keeping the screen awake uses battery.

## Testing

Add `?test=1&speed=60` to the address and one real second becomes one timer minute, so a 20-minute run takes 20 seconds. `speed` without `test=1` is ignored and removed from the address. Test speed only works in a browser tab: the Home Screen app always runs in real time, and a sped-up run shows a pink "Test speed" banner. Don't save a Home Screen icon from a test link. `&mode=ryan` or `&mode=classic` and `&min=20` preset the screen. With test on, `&from=8` starts the clock with 8 seconds left (`&from=-40` starts 40 seconds over), for checking a stage without waiting. Every event is logged to the browser console with a `[timer]` prefix and kept in `window.__timerLog`.

## Files

| File | What it is |
|---|---|
| `index.html` | The page |
| `styles.css` | Both themes |
| `app.js` | Timer, events, sound synthesis, wake lock, own-track storage |
| `sw.js` | Offline support (network first, cache when offline) |
| `manifest.webmanifest`, `icons/` | Home Screen name and icon |
