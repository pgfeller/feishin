# DLNA web casting - real-device smoke test

Manual checklist for the web/Docker DLNA path (Jellyfin PlayTo).
See `docs/adr/0001-dlna-casting-web-client-jellyfin-playto.md` for the
architecture and known renderer limitations. Run against a Docker-hosted
Feishin build with a Jellyfin server that has the DLNA plugin enabled and
at least one renderer on the same LAN.

Record: date, Jellyfin version, DLNA plugin version, Feishin commit,
renderer make/model, and browser. Re-run when the transport changes.

## Setup

- [ ] Jellyfin DLNA plugin enabled; renderer discovered by Jellyfin
      (visible under Jellyfin dashboard sessions / devices).
- [ ] Feishin web client signs in with a normal (non-admin) Jellyfin user.
- [ ] Cast button is visible for Jellyfin; absent for Navidrome/Subsonic.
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
- [ ] Volume slider changes renderer volume; mute toggles.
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
