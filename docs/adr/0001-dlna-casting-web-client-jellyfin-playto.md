# 0001. DLNA casting in the Docker/web client via Jellyfin PlayTo

- Status: Accepted
- Date: 2026-12-27
- Issue: pgfeller/feishin#13

## Context

DLNA casting is Electron-only: SSDP discovery and SOAP control run in the
Electron main process behind `window.api.dlnaPlayer`, and the cast control is
hidden when `isElectron()` is false. The official Docker image serves the
static web build with nginx, so no multicast-enabled service exists there.

## Decision

Use Jellyfin server-side DLNA (PlayTo) from the browser. The browser talks
only to Jellyfin, using the existing per-user Jellyfin credential; Jellyfin
performs discovery and renderer control. No standalone Node DLNA backend, no
admin token, and no unauthenticated LAN API are added.

Transport, in `src/renderer/features/player/casting/`:

- `CastTransport` abstraction (list devices, play queue, play/pause/stop,
  seek, volume, mute, next/previous, state sync).
- `JellyfinPlayToTransport` implementation on Jellyfin session APIs:
  `GET /Sessions` for discovery (filtered client-side to `Client` "DLNA"
  with `SupportsMediaControl` not explicitly false) and state,
  `POST /Sessions/{sessionId}/Playing` (`PlayNow` with `itemIds` and
  `startIndex`), and `POST /Sessions/{sessionId}/Playing/{command}` for
  Stop/Pause/Unpause/Seek/NextTrack/PreviousTrack. Volume uses the general
  command `SetVolume` and mute uses `Mute`/`Unmute`.
- Electron DLNA (SSDP/SOAP) is unchanged and remains the desktop path.

Queue ownership: Feishin's player store remains the source of truth for the
queue and current index. On track change the web engine re-sends the whole
play order with `PlayNow` and `startIndex`, so Jellyfin owns only the
renderer-side queue. End-of-queue stops on the renderer; Feishin does not
wrap around unless repeat is set in the store.

Reload / reconnect: Jellyfin sessions persist server-side. On reload the
picker re-lists sessions; if the previously selected device is still
controllable, the user can re-select it and playback resumes from the
store's current position. Browser close: Jellyfin keeps the renderer
playing; Feishin does not stop the device on unload, matching the Electron
passive-disconnect behaviour.

Concurrent controllers: Jellyfin arbitrates by `controllingUserId`. The
last controller wins; Feishin polls `GET /Sessions` and mirrors the
renderer-reported `NowPlayingItem` and `PlayState` into the player store.
If another client takes over, the poll detects a different current item
and Feishin follows the renderer.

Security: only the signed-in user's credential is used (the full
`MediaBrowser ... Token="..."` Authorization header, as elsewhere in the
client). `controllableByUserId` is not user-scoped for user-less DLNA
sessions, so the client-side filter above is the only isolation and
controlling another user's renderer session remains possible where
Jellyfin's shared-device policy allows it. Renderer URLs, stream URLs,
and device control URLs are never exposed to the browser; Jellyfin
resolves them server-side.

## Known limitations (hardware-unverified)

Prior spike (Jellyfin 12.4.0, DLNA plugin 14.0.0.0, Sonos-class renderers)
found Seek and Pause to be no-ops on the tested renderer and direct/transcoded
Seek returning 204 without seeking. Those findings are flagged for
re-validation on real hardware; this implementation surfaces unsupported or
failed operations as errors/toasts instead of assuming success, and
`PlayState.CanSeek` is honoured for seek capability. `SetVolume` uses the
live-proven encoding `{"Name":"SetVolume","Arguments":{"Volume":"<0-100>"}}`
(Volume key, string value; verified 204 on Jellyfin 12.4.0, volume
read-back unreliable - fire-and-forget). `controllableByUserId` is not
user-scoped for user-less DLNA sessions, so devices are additionally
filtered client-side to `Client` "DLNA" with `SupportsMediaControl` not
explicitly false. Real-device smoke testing of this client build is still
required before it is considered proven.

## Consequences

- Web casting works only for Jellyfin servers with the DLNA plugin enabled;
  Navidrome/Subsonic web users still see no cast control.
- Grouping, speaker properties, and speed controls are Electron-only.
- `PlayerType.DLNA` is reused in the web build; `audio-players` renders the
  Jellyfin cast engine instead of the Electron engine when `!isElectron()`.
