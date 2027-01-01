# DLNA web casting - real-device smoke test

Manual checklist for the web/Docker DLNA path.
See `docs/adr/0001-dlna-casting-web-client-jellyfin-playto.md` for the
architecture and known renderer limitations. Run against a Docker-hosted
Feishin build with a Jellyfin server that has the DLNA plugin enabled and
at least one renderer on the same LAN.

Record: date, Jellyfin version, DLNA plugin version, Feishin commit,
renderer make/model, and browser. Re-run when the transport changes.

## Backend parity status

The Node service has mock-covered Jellyfin authentication, configured-server
allowlisting, bounded SSDP description parsing, SOAP transport, opaque-ID
discovery, and playback, volume, mute, group, and speaker-property commands.
The web client now uses the helper for renderer discovery/control and shares
the Electron cast picker and related controls. Web playback sends current and
next media URLs through the helper and polls renderer state. The web player uses
repeat-aware next-URI setup and responds to a renderer stop transition when the
reported position is at its duration; if timing data is unavailable, it mirrors
the stop as a pause. Radio, speed processing, some playback handoff behavior,
and event-equivalent live group updates are still incomplete, so this is not
full web/Electron parity.

The helper control socket is intentionally not renderer-reachable. The
separate, explicitly configured media base URL/port and session-bound expiring
tokens are implemented, including active-stream revocation and concurrency
bounds. Bounded FFmpeg speed processing is also implemented through that relay
with process, output-size, and storage limits, plus cancellation and session
cleanup. A local sample transcode passes, but speed playback is not verified
with a real renderer. Web DLNA radio is unsupported by default: radio station
records expose user-configured URLs, not trusted provider IDs. Do not send
those URLs to the helper. Enable radio only after an authenticated station
resolver or finite operator host allowlist and redirect/address validation are
implemented. Visual parity also remains unverified until equivalent browser
and Electron states are compared at fixed desktop and mobile viewports.

The shared mobile full-screen player now shows the DLNA cast picker in its
header and adds a volume slider while DLNA playback is selected. The volume
slider uses the existing DLNA volume path and has a visible label associated
with the slider. The cast popover width is capped to the viewport. Electron
picker reflow was verified on 2027-01-01 at 320, 390, and 1280 CSS px in the
loading state; the 320px popover measured 288px wide and the document did not
overflow. A connected-DLNA mobile volume screenshot and matching web screenshot
remain pending. A fresh unauthenticated context at port 9181 rendered the
expected "Server required" form, with no console errors; this resolves the
earlier blank-page observation as a test-context issue rather than a confirmed
container defect. A retained authenticated 390x844 context rendered the
full-screen player with only the seek slider visible. It did not establish
active DLNA playback, so the missing volume row does not confirm a product
defect. No credentials were entered and no renderer controls were used. Do not
connect or start playback solely to produce a screenshot.

## Accessibility evidence (2027-01-01, partial)

- `uxg contrast` measured the DLNA Devices heading at 14.08:1 (`#e1e1e1` on
  `#141414`).
- `uxg axe` 4.14.0 on the Electron UI at 1280px reported page-level
  `aria-allowed-attr`, unnamed buttons/commands/sliders, and missing
  `<html lang>`; at 360px it reported missing `<html lang>`. The cast-open
  state was not isolated, so this is not a DLNA-specific accessibility pass.
- Keyboard activation, screen-reader output, 400% zoom, real-device checks,
  and a complete WCAG audit remain unverified.

An opt-in `DLNA_MEDIA_BASE_URL` and `DLNA_MEDIA_PORT` now enable a separate
renderer-facing byte-range media proxy. Set the base URL to an address and
port the renderer can reach, for example `http://<docker-host-lan-ip>:9192/`,
and ensure the host firewall allows that port from the trusted LAN. The helper
uses opaque, expiring, session-bound tokens and fetches only media under the
authenticated, configured Jellyfin server. Leave the base URL empty to keep
direct configured-server media URLs. Do not expose the Unix-socket control API
on TCP. The relay includes bounded FFmpeg speed processing, but has not been
verified with a real renderer.

Docker builds the API into the Feishin image and can run it as an opt-in
`dlna-helper` Compose service. On Linux, that service uses host networking for
SSDP multicast while exposing its HTTP API to nginx only through a shared Unix
socket. Configure `SERVER_URL` and `REMOTE_URL` in the Compose environment;
the helper only authenticates against those configured origins. Enable it with
`docker compose --profile dlna up`.

On 2027-01-01, host-side SSDP discovery found seven renderer endpoints, and
the helper's topology reader consolidated two Sonos entries as stereo pairs
using `GetZoneGroupState` and the `ChannelMapSet`/`HTSatChanMapSet` markers,
matching the current Electron logic. Topology members are merged only when
their UUIDs were also discovered by SSDP. The supplied Jellyfin public info
endpoint responded with version 12.4.0. An isolated Docker test stack then
verified authentication and Sonos discovery through nginx and the helper's
shared Unix socket; the web picker displayed the pair entry. The helper
container uses host networking and the web container is bound to localhost.
This confirms the Linux host-network discovery path. A user-assisted control
check connected to the selected `Büro (Stereo Pair)` entry while its reported
transport state was `PAUSED_PLAYBACK`: the web volume slider changed the
renderer from 12% to 3%, renderer state read-back confirmed 3%, and the slider
restored the original 12%. The final renderer state remained paused; playback
was not started. This verifies volume control and read/restore for this pair
only. Other renderer controls, playback, and queue behavior remain unverified.
Docker Desktop host networking requires separate opt-in and its SSDP multicast
behavior is unverified. Record the exact engine, host OS, and network
configuration when running the remaining control checklist below. Mock tests
do not satisfy those control gates.

The Compose `dlna-helper` service explicitly runs
`node /app/out/server/helper-entrypoint.js`; without this override the image's
default nginx command would not create the Unix socket. The production web
build passes with a 4 GiB Node heap.

## Setup

- [ ] Jellyfin DLNA plugin enabled; renderer discovered by Jellyfin
      (visible under Jellyfin dashboard sessions / devices).
- [ ] Feishin web client signs in with a normal (non-admin) Jellyfin user.
- [ ] Cast button is visible for Jellyfin; absent for Navidrome/Subsonic.
- [ ] At 390x844, the mobile full-screen player exposes the cast picker; while
      DLNA is connected, it exposes the volume slider and mute control with a
      visible, associated volume label.
- [x] At 320px, the Electron cast popover fits without clipping or horizontal
      scrolling in the loading state (288px wide; document width remains
      320px). At 390px and 1280px, the popover measured 340px wide.
- [ ] Electron build still offers its existing DLNA picker (no regression).

## Discovery and selection

- [ ] Cast picker lists the renderer by device name.
- [ ] Non-DLNA sessions (other clients) do not appear in the picker.
- [ ] Selecting a renderer starts playback of the current track.
- [ ] Selecting a second renderer switches playback to it.

## Playback controls

- [ ] Play / Pause toggles; player UI state matches the renderer.
      Note: some renderers (Sonos-class, Jellyfin 12.4.0 spike) treat
      Pause as a no-op while Jellyfin returns 204 - record result.
- [ ] Stop stops the renderer and resets the player UI.
- [ ] Next / Previous advance and rewind to the correct track.
- [ ] Seek moves the playhead where supported; record renderers where
      Seek returns 204 without seeking (known limitation).
- [x] Volume slider changes renderer volume; a 12% to 3% change and restoration
      to 12% were verified on the selected stereo pair without playback.
- [ ] Mute toggles renderer mute state.
- [ ] Playback state (current item, position, play state) updates
      without a manual refresh (2s poll).

## Queue

- [ ] Multi-track queue: tracks advance in queue order on the renderer
      with no manual intervention.
- [ ] End of queue (repeat off): renderer stops; UI does not wrap around.
- [ ] End of queue (repeat on): queue repeats from the first track.
- [ ] Shuffling / reordering in Feishin re-sends the play order and the
      renderer follows.

## Reload, browser close, concurrency

- [ ] Reloading the page while casting: picker re-lists the renderer;
      re-selecting resumes from the store's current position.
- [ ] Closing the browser tab: renderer keeps playing (Jellyfin session
      persists); no stop is sent on unload.
- [ ] Taking over the renderer from another Jellyfin client: Feishin
      follows the renderer's reported current item.
- [ ] Taking over from Feishin via another client: Feishin mirrors the
      new controller's state on the next poll.

## Failure handling

- [ ] Renderer powered off mid-playback: controls surface an error/toast
      instead of silently succeeding.
- [ ] Jellyfin server unreachable: picker/controls fail clearly, local
      playback is unaffected.

## Result

- Renderer: __________  Jellyfin: ______  Plugin: ______  Commit: ______
- Pass / Fail per section, with notes on no-op operations (Seek, Pause,
  volume read-back) observed on this hardware.

### Partial run (2026-12-27, SYMFONISK Bookshelf, Jellyfin 12.4.0)

Verified live against the Docker web build:

- Discovery: picker lists DLNA renderers; selecting one connects
  ("Casting to ..." + Disconnect). Non-DLNA sessions filtered out.
- Play: first Play after connecting sends `PlayNow` with the full queue
  and `startIndex` (regression: previously only `Unpause` was sent).
  Next re-sends the queue with the new `startIndex`. Both return 204.
- State poll: 2s `GET /Sessions` succeeds and no longer logs `notFound`
  (regression: `activeWithinSeconds=300` excluded DLNA sessions, whose
  `LastActivityDate` is stale).
- Pause: `POST .../Playing/Pause` returns 500 from this renderer
  (known Sonos-class limitation); resume via `Unpause` returns 204.
- Position in the UI stayed at 0:00 while playing; the renderer does
  not report `PositionTicks` reliably on this session.
- SetVolume 30 on connect returns 400 from this session; connection
  still succeeds. Volume slider behaviour not yet verified.
- Not yet verified: natural track progression, end of queue, Stop,
  Previous, Seek, volume, reload/close/concurrency, failure handling.
