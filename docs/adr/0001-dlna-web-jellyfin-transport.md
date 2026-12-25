# ADR 0001: DLNA web playback uses Jellyfin PlayTo sessions (Jellyfin-only, gated)

- Status: Accepted (Phase 2 gated on live spike, see "Live gate" - partial pass 2026-12-25; seek and absolute volume unsupported on tested renderer)
- Date: 2026-12-25
- Issue: #3 (parent: #1)
- Supersedes: none

## Context

The Docker/web build ships only the static web client (`Dockerfile` runs
`build:web` into nginx). DLNA discovery and control exist only in Electron:
`src/main/features/core/dlna/{index,soap-client,ssdp-discovery}.ts` behind
IPC, exposed via `src/preload/dlna-player.ts`, and the renderer hides the
cast control when `!isElectron()`. No browser bridge exists.

Phase 1 must prove or disprove Jellyfin server-side DLNA control from a
browser before any implementation, and decide queue ownership, reload /
reconnect / browser-close policy, concurrent-controller policy, and the
security model.

## Spike evidence

### Live spike: PARTIAL PASS - control plane proven, queue read model disproven

Run 2026-12-25 against Jellyfin 12.4.0 (`server-02.ehrendingen:8096`,
DLNA plugin 14.0.0.0, 11 DLNA renderers: Sonos/SYMFONISK). Target
renderer: Sonos SYMFONISK bookshelf (Büro, `6681f7d7...`). Read-only
checks first, then authorized control tests with a short track; playback
stopped and volume restored afterwards. Corrections to the API-surface
table below:

- **Listing:** `GET /Sessions?controllableByUserId={userId}` returns
  all 11 DLNA sessions, but identical results for two different users,
  including other users' non-DLNA sessions. The filter is NOT
  user-scoped. Client-side filtering to `Client === "DLNA" &&
  SupportsMediaControl` is mandatory; one DLNA session had
  `SupportsMediaControl=false` and is excluded by it. User-less DLNA
  sessions ARE returned.
- **Queue read model: disproven.** `NowPlayingQueue` was `[]` and
  `PlaylistItemId` null on a natively playing DLNA session AND after a
  PlayTo `PlayNow` with two items. The PlayTo playlist is server-side
  only; `GET /Sessions` exposes `NowPlayingItem` and `PlayState`, not
  the queue. Phase 2 must track the queue in the browser (decision 3).
- **Play/queue/transport: pass.** `PlayNow` (two items) plays and
  `NextTrack` advances to the second item. One first `PlayNow` attempt
  returned 404 and the now-playing item changed between polls - a
  concurrent controller was active; retries returned 204. `Stop` works.
  `PlayNext`/`PlayLast`/`PreviousTrack` untested. `Pause`/`Unpause`
  returned 204 (state poll was confounded by the concurrent
  controller).
- **Seek: no-op on this renderer.** `Seek?seekPositionTicks=200000000`
  returned 204 but position advanced exactly as if unseeked (4s to 7s
  over 3s). Phase 2 must not surface seek as reliable for DLNA.
- **Volume: relative only, fire-and-forget.** `Mute`/`Unmute` and
  `VolumeUp`/`VolumeDown` return 204. Absolute `SetVolume` returned
  400 in every form tried (`VolumeLevel` property, `Args`,
  `Arguments.VolumeLevel`). `VolumeLevel`/`IsMuted` are never populated
  on DLNA sessions, so volume is not readable back.
- **Auth quirk:** a bare `X-MediaBrowser-Api-Key` header returns 401 on
  12.4; the full `Authorization: MediaBrowser ... Token="..."` header
  works - consistent with Feishin's existing `createAuthHeader`.

### API surface: proven from upstream sources

Sources checked 2026-12-25: Jellyfin stable OpenAPI
(`api.jellyfin.org/openapi/jellyfin-openapi-stable.json`) and
`jellyfin/jellyfin-plugin-dlna` (`PlayTo/PlayToSession.cs`,
`PlayTo/PlayToManager.cs`, `master`). In-repo, Feishin already calls
`GET sessions` (`getPlayQueue`, `src/renderer/api/jellyfin/jellyfin-api.ts`)
and reports playback via `POST sessions/playing*`, but no remote-control
endpoints are wired yet.

| Need | Endpoint / mechanism | Evidence |
|---|---|---|
| List renderers | `GET /Sessions?controllableByUserId={userId}` | Returns `SessionInfoDto[]` with `Client`, `DeviceName`, `DeviceId`, `SupportsMediaControl`, `SupportedCommands`, `PlayState`, `NowPlayingQueue`. The DLNA plugin creates one session per renderer with `Client="DLNA"`, `SupportsMediaControl=true`, and reports capabilities (`VolumeUp/Down`, `Mute/Unmute`, `ToggleMute`, `SetVolume`, `PlayMediaSource`). Filter client-side to `Client === "DLNA" && SupportsMediaControl`; do not trust `controllableByUserId` alone - DLNA sessions are created with no owning user, so whether the filter returns them must be confirmed live. |
| Play queue | `POST /Sessions/{sessionId}/Playing?playCommand=PlayNow|PlayNext|PlayLast&itemIds=...&startIndex=...` | `PlayToSession.SendPlayCommand` builds a server-side playlist from `itemIds`; `PlayNext`/`PlayLast` queue onto the active playlist instead of replacing it. |
| Play/pause/stop/next/previous/seek | `POST /Sessions/{sessionId}/Playing/{Stop\|Pause\|Unpause\|PlayPause\|NextTrack\|PreviousTrack\|Seek}` (`seekPositionTicks` for Seek) | Handled by `SendPlaystateCommand`. `Rewind`/`FastForward` are accepted by the API but are no-ops in the plugin - Phase 2 must not surface them. Seek uses the device's own seek only for direct streams; transcoded streams are re-streamed from the new position. |
| Volume / mute | `POST /Sessions/{sessionId}/Command` with `GeneralCommand` `VolumeUp`, `VolumeDown`, `Mute`, `Unmute`, `ToggleMute` (JSON body, 12.x) | Handled by `SendGeneralCommand`. Live: relative volume and mute return 204; absolute `SetVolume` returns 400; `VolumeLevel`/`IsMuted` are never reported for DLNA sessions. There is no volume field on the playstate endpoint. |
| State updates | Poll `GET /Sessions` | `PlayToSession` reports progress via `_sessionManager.OnPlaybackProgress`, which updates `PlayState` / `NowPlayingItem` - live-confirmed. `NowPlayingQueue` is NOT populated for DLNA sessions (live-disproven); the queue read model is browser-tracked. No push channel is exposed by the session API in the current Feishin web client (no WebSocket usage in `src/renderer`), so Phase 2 polls; interval and backoff are a Phase 2 tuning item. |
| Auth | Existing `Authorization` header (`createAuthHeader` + `Token="..."`) | Same per-user credential Feishin already sends to Jellyfin. All session endpoints return 401/403 for unauthenticated or unauthorized callers. |

### Standalone-backend fallback audit (if the live gate fails)

Inventory of the Electron-only code, for extraction cost only - not
selected:

| File | Node/Electron dependencies | Portability |
|---|---|---|
| `ssdp-discovery.ts` (175 lines) | `dgram`, `http`, `os`, main `logger` | Portable as-is except the logger. Sends SSDP `M-SEARCH` to `239.255.255.250:1900` per interface; requires LAN multicast (host networking), not just published UDP 1900. |
| `soap-client.ts` (502 lines) | `electron.net`, main `logger` | Portable: swap `net` for `fetch`/`http` and the logger. Pure SOAP/AVTransport/RenderingControl calls plus Sonos topology helpers. Exact `AVTransport:1` / `RenderingControl:1` URN checks also live in `ssdp-discovery.ts` - version-2 renderers may be rejected. |
| `index.ts` (2301 lines) | `electron` (`ipcMain`, `getMainWindow`), `child_process` (ffmpeg speed proxy), `fs`/`path`/`crypto`/`http`/`os` | Not portable as-is. The transport state machine is reusable; the IPC handlers, window event pushes, and ffmpeg speed-file proxy must be re-expressed. |
| `src/preload/dlna-player.ts` | `ipcRenderer` | Defines the API surface to mirror: `discover`, `connect`, `disconnect`, `disconnectPassive`, `playUrl`, `setNextUrl`, `clearNextUrl`, `play`, `pause`, `stop`, `seek`, `volume`, `mute`, `getPosition`, `getGroupState`, `addGroupMember`, `removeGroupMember`, speaker properties, speed-proxy calls. A web transport would expose the same surface over authenticated HTTP/WebSocket. |

Fallback requirements if ever adopted: authenticated HTTP/WebSocket API
(reuse the user's Jellyfin credential, never a shared admin token),
origin/CSRF checks, SSRF validation of discovered device/control URLs,
LAN scoping, host networking for multicast, and a separate service so
the static nginx frontend stays on bridge networking.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#2d3748', 'primaryColorSecondary': '#4a5568', 'edgeLabelBackground': '#e2e8f0' }}}%>

graph TD
    Browser[Feishin web client - browser] -->|Authorization token, GET /Sessions| Jellyfin[Jellyfin server - DLNA plugin PlayToSession]
    Browser -->|POST /Sessions/{id}/Playing, Command| Jellyfin
    Jellyfin -->|SSDP discovery, SOAP AVTransport / RenderingControl| Renderer[DLNA MediaRenderer]
    Jellyfin -->|stream URL| Renderer
    Browser -.->|poll GET /Sessions for PlayState / NowPlayingQueue| Jellyfin

    classDef ui fill:#e2e8f0,stroke:#4a5568,stroke-width:2px;
    classDef api fill:#48bb78,color:#ffffff,stroke:#48bb78,stroke-width:2px;
    classDef service fill:#f6e05e,color:#2d3748,stroke:#f6e05e,stroke-width:2px;
    classDef device fill:#ed8936,color:#ffffff,stroke:#ed8936,stroke-width:2px;

    class Browser ui
    class Jellyfin api
    class Renderer device
```

## Decision

1. **Architecture: Jellyfin transport.** Phase 2 drives DLNA renderers
   through Jellyfin PlayTo sessions using the endpoints above. No new
   backend, no direct SOAP/SSDP from the browser, no changes to the
   Docker image. The standalone backend is deferred; revisit only if
   the live gate fails on a required operation (listing, play, queue
   progression, volume, or seek).
2. **Scope: Jellyfin-only.** Navidrome/OpenSubsonic DLNA support is a
   separate decision and out of scope for Phase 2.
3. **Queue ownership: Jellyfin server, browser-tracked read model.**
   The `PlayToSession` playlist is authoritative for playback order,
   but live testing proved `GET /Sessions` never exposes it for DLNA
   sessions (`NowPlayingQueue` stays `[]`, `PlaylistItemId` null even
   after a PlayTo `PlayNow`). The browser therefore owns the queue
   read model: it sends `itemIds` with `PlayNow` / `PlayNext` /
   `PlayLast`, tracks order locally, and uses `NowPlayingItem` +
   `PlayState` only to reconcile the current item and position. The
   queue is not recoverable after reload; on re-attach Phase 2 shows
   the current item only, never a reconstructed queue. Multi-room /
   grouping and local-to-renderer handoff remain out of scope.
4. **Reload / reconnect / browser close:** Playback continues on the
   renderer after reload, reconnect, or browser close - the Jellyfin
   session owns it, and closing the browser must not stop playback.
   On load, the web client re-lists sessions and re-attaches to a
   surviving DLNA session by `Id` (read-only state first, commands only
   after re-attach). If the session is gone (device left, Jellyfin
   restarted, session expired), the queue is considered lost: show
   "renderer unavailable" and require re-selection; never auto-resume
   playback.
5. **Concurrent controllers:** Last controller wins at the Jellyfin
   session level. Live testing showed `controllableByUserId` is not
   user-scoped, so Phase 2 filters client-side to
   `Client === "DLNA" && SupportsMediaControl` and only controls
   sessions after the user's Jellyfin policy permits remote control
   (`EnableRemoteControlOfOtherUsers` / `EnableSharedDeviceControl`)
   is checked. A second controller taking over is accepted behavior
   (same as Jellyfin's own clients); Phase 2 must not attempt device
   lock, and must surface a taken-over session as unavailable on the
   next poll rather than issuing conflicting commands. Groups (Sonos
   topology) are not created via this path.
6. **Security model:** Reuse the existing per-user Jellyfin
   `Authorization` credential exactly as other Jellyfin calls do. No
   new token, no admin credential delivered to the browser, no
   unauthenticated endpoint, no renderer URLs or stream URLs exposed
   to the browser. `itemIds` must belong to the current user's library
   (enforced by Jellyfin's own authorization on the Play call).
   Volume/transport commands go only to session IDs obtained from
   `GET /Sessions` and passing the client-side DLNA filter above.
   Seek is not offered for DLNA (live no-op on the tested renderer).

## Consequences

- Phase 2 is a renderer-only change: new Jellyfin API definitions in
  `src/renderer/api/jellyfin/` (sessions list/control, following
  `docs/agents/api.md`), a web transport behind the existing
  `dlnaPlayer` surface, and removal of the `!isElectron()` gate for
  Jellyfin servers. Electron DLNA and local playback are untouched.
- State is poll-based until a push mechanism is proven; UI must
  tolerate stale positions between polls.
- Renderer compatibility (DIDL-Lite, MIME, transcoding, next-track,
  version-2 services) is bounded by Jellyfin's DLNA profiles, not by
  Feishin's Electron code.

## Live gate (required before Phase 2)

Against a real Jellyfin instance with the DLNA plugin enabled and at
least one real renderer, from a browser context, record pass/fail for:

- [x] `GET /Sessions?controllableByUserId=...` lists the renderer with
      `Client="DLNA"` and `SupportsMediaControl=true` (or document the
      fallback filter that works). PASS with mandatory client-side
      filter: the parameter is not user-scoped (identical 11 results
      for two users).
- [~] `PlayNow` with multiple `itemIds` plays and advances through the
      queue; `PlayNext`/`PlayLast` queue without interrupting playback.
      PARTIAL: `PlayNow` (2 items) and `NextTrack` advance pass;
      `PlayNext`/`PlayLast` untested.
- [~] Play, pause, stop, next, previous work; `Seek` works for a
      direct-stream track and behaves sanely for a transcoded track.
      PARTIAL: stop/next pass; pause/unpause 204 (state poll confounded
      by a concurrent controller); previous untested; `Seek` is a
      no-op on the tested Sonos renderer.
- [~] `SetVolume` / `Mute` change the renderer volume. PARTIAL:
      `Mute`/`Unmute`/`VolumeUp`/`VolumeDown` return 204 (fire-and-
      forget, no read-back); absolute `SetVolume` returns 400.
- [~] Polling `GET /Sessions` reflects `PlayState` and
      `NowPlayingQueue` within an acceptable interval. PARTIAL:
      `PlayState`/`NowPlayingItem` update promptly; `NowPlayingQueue`
      is always empty for DLNA sessions.
- [ ] Reload re-attaches to the surviving session; browser close does
      not stop playback; session loss is reported, not auto-resumed.
      UNTESTED (requires a browser build).
- [ ] A second Jellyfin client controlling the same session results
      in last-writer-wins with no conflicting commands from Feishin.
      UNTESTED as a controlled test; concurrent control was observed
      incidentally (now-playing item changed between polls).
- [~] Unauthenticated and other-user requests are rejected (401/403).
      PARTIAL: bad key and bare API-key header returned 401; other-user
      rejection untested (API-key auth is admin-scoped).

If any required operation fails, stop Phase 2 on the Jellyfin
transport and re-open this ADR for the standalone-backend option.
