---
goal: Bring web DLNA casting to Electron feature and visual parity
version: 1.8
date_created: 2026-12-30
last_updated: 2027-01-01
owner: pgfeller
status: 'In progress'
tags: [feature, dlna, web, architecture, docker]
---

# Introduction

![Status: In progress](https://img.shields.io/badge/status-In%20progress-yellow)

This plan brings Docker/web DLNA casting toward Electron feature and visual parity for all in-scope non-radio behavior. Web DLNA radio is explicitly out of scope by user decision; do not add it. Implementation uses an authenticated helper because browsers cannot perform general SSDP multicast or reliably call renderer SOAP endpoints. Deterministic mocks are authorized while live account and renderer verification is unavailable; mock results do not satisfy the live release gates.

Implementation now includes the authenticated, configured-server-bound Node helper, the shared Electron/web cast picker and controls, and web playback commands through the helper, including repeat-aware next-URI queueing and state polling. Group actions are connected. A renderer transition from active playback to stopped advances the Feishin queue when the renderer reports a reliable end position; otherwise the local player mirrors a remote stop as a pause. Helper-side FFmpeg speed transcoding processes only authenticated, configured-server media through the tokenized media listener. Web radio is out of scope by user decision; event-equivalent updates and some handoff behavior remain incomplete. Web/Electron screenshot comparison is partially complete, but matched active-renderer state and desktop comparisons remain open. Unit tests include a real FFmpeg sample through the relay. Docker/mock checks do not prove multicast discovery or real renderer control.

### Feasibility decision

In-scope non-radio parity is technically achievable with the helper architecture; the browser restriction is addressed by the helper's multicast/control plane. The helper has an optional renderer-facing media relay with byte-range forwarding and opaque expiring session-bound URLs, enabled only when the operator configures a renderer-reachable `DLNA_MEDIA_BASE_URL` and matching `DLNA_MEDIA_PORT`. It proxies only configured-server media, bounds concurrent requests, revokes active streams with their session, and leaves the control API Unix-socket-only. Helper-side FFmpeg speed processing is implemented with speed and pitch settings, bounded process time/output/storage, per-session job limits, cancellation, and cleanup. Unit tests cover the relay and a real local audio transcode, but renderer access and speed playback have not been verified on hardware. Web DLNA radio remains unsupported and out of scope; preserve the existing configured-server URL checks and Electron behavior.

The shared picker/control components provide code-level UI reuse. The mobile full-screen player exposes the DLNA cast picker and, during DLNA playback, a touch volume slider with a visible label. TASK-026 adds a thumb-level accessible name, keyboard-operable stereo-pair buttons, and higher-contrast disconnect/remove labels; rendered verification is still pending. The slider writes only after a pending user slider/wheel change, and the web cast player treats initial volume/mute values as baselines per renderer, avoiding control commands on mount, device attachment, or switching renderers. The cast popover width is capped to the viewport. Electron picker reflow was measured at 320, 390, and 1280 CSS px; the document width matched each viewport in the loading state. On 2027-01-01, branch-built web screenshots were captured at 390x844 and 320x800 while connected to `Sub (Stereo Pair)`. At 320x800, document and body widths both equal 320px. The mobile layouts closely match the Electron references, but the Electron screenshot shows `Büro (Stereo Pair)` and a paused 20/25 queue while Web shows `Sub (Stereo Pair)` and has no local current song/queue; consequently Web disables its main play button. These are not equivalent active-renderer states. After a passive Web disconnect, two discovery refreshes did not list `Büro`; the available results included `Sub (Stereo Pair)` and `Schlafzimmer (Stereo Pair)`. The user selected Sub for current comparison and deferred investigating the name discrepancy. On reconnect, the browser trace showed `getState` returning `PAUSED_PLAYBACK` with volume 30, followed by an automatic `setVolume(30)`; this re-sent the reported level, with no evidence of a volume-value change. No manual slider change or playback action was performed. Desktop references are also not matched: Electron is 1920x1048 on the full player with the cast dialog open, while the Web capture is 1920x1048 on the track-list page with `Sub` connected and its cast dialog open. Use the branch-built preview on port 9182; port 9181 serves a stale bundle. Web authentication persists for the same browser profile and origin, but Electron credentials are not shared with Web.

### Current implementation status

- **Implemented locally**: authenticated helper and same-origin Unix-socket proxy; opaque discovery IDs; shared cast UI; web connect/disconnect, playback, seek, volume/mute, groups, speaker properties, repeat-aware next-URI setup, and queue response to reported renderer stops; mock and unit coverage. Helper discovery now follows upstream Electron's Sonos topology approach: query `GetZoneGroupState`, merge only members already found by SSDP, and mark `ChannelMapSet` groups without `HTSatChanMapSet` as stereo pairs. Synthetic members from topology are intentionally omitted unless separately discovered.
- **Not yet at parity**: real-renderer verification of speed processing; complete event-equivalent state updates and handoff behavior; reliable end detection on renderers that do not report position/duration; matched visual E2E coverage; same-renderer comparison for `Büro`, which was absent from Web discovery. Radio is explicitly excluded from Web scope.
- **Live verification on 2027-01-01**: an isolated host-network helper and localhost-only web container authenticated through the Unix socket, discovered the Sonos topology, and showed the pair entry in the web picker. The helper Compose service now runs its Node entrypoint explicitly. On a selected stereo-pair renderer, the web volume change was confirmed by state read-back and the original volume was restored; transport remained paused and playback was not started.
- **Mobile controls on 2027-01-01**: the shared mobile full-screen player renders `DlnaCastButton` in its header and `DlnaVolumeButton` with a mobile slider only when playback type is DLNA. The slider has a visible label; source now sets the slider thumb's accessible name, but the built Web DOM has not been refreshed to verify it. The cast popover width is capped to the viewport; the header controls have 44px minimum touch targets. Electron references exist at 390x844 and 320x800. Branch-built Web active-DLNA references exist at the same dimensions. At 320x800, the Web document and body widths are both 320px with no horizontal overflow. The main play control is disabled on Web because its local queue is empty; Electron's reference has a 20/25 queue. The Web reference used `Sub (Stereo Pair)`, while Electron used `Büro (Stereo Pair)`, so active-device parity is not established. The user chose Sub for the current comparison and asked that the name discrepancy be investigated later.
- **Accessibility spot-check on 2027-01-01**: the read-only Web audit used axe-core 4.14.0 at 1280px and reported missing image alternatives, unnamed buttons/commands/sliders, and unsupported ARIA usage at page level. Baseline DOM inspection confirmed the DLNA volume slider role had no accessible name. The connected `Disconnect` label was `#cc3232` on `#0c0c0c`, measured at 3.79:1, below 4.5:1 for normal text. Code inspection also found stereo-pair picker rows were clickable `div` elements rather than keyboard-operable controls. Source remediation is now implemented and passed targeted ESLint/Stylelint, web typecheck, a web production build with a 4 GiB Node heap, and the existing casting unit tests. Rendered name, keyboard/focus behavior, and contrast still need verification at 1280px and 360px: port 9182 serves a static production preview rather than HMR, and its DLNA command requests currently return HTTP 401. No renderer controls were invoked during this verification. Unrelated page-level findings are not included in TASK-026.
- **Release gates still open**: remaining real-device controls, queue/playback/speed checks, and screenshot/interaction comparison between Electron and web. The volume read/change/restore check passed for this pair only. Docker Desktop multicast remains unverified. Host-side SSDP discovery found seven renderer endpoints and the helper topology reader consolidated two Sonos pair entries; the supplied Jellyfin public info endpoint reported version 12.4.0.
- **Build note**: production web build passed after increasing Node's heap to 4 GiB; the default heap previously exhausted memory.

## 1. Requirements & Constraints

- **REQ-001**: Expose the in-scope non-radio DLNA capabilities declared by `src/preload/dlna-player.ts`: discovery, connect, active/passive disconnect, URL playback, next-URL queueing and clearing, play, pause, stop, seek, volume, mute, position, group add/remove/state, group-member volume/mute, speaker properties, speed-file prepare/check/cancel, and speed proxy lifecycle.
- **REQ-002**: Preserve the existing Electron DLNA behavior in `src/main/features/core/dlna/index.ts` and `src/renderer/features/player/audio-player/engine/dlna-player-engine.tsx`; changing the transport boundary must not remove desktop-only support.
- **REQ-003**: Make the web client use the same cast picker, group builder, connected/group states, speaker-property UI, volume UI, error messages, and interaction layout as Electron by rendering shared React components rather than a separate web-only picker.
- **REQ-004**: Keep renderer operations behind `CastTransport` in `src/renderer/features/player/casting/cast-transport.ts`; do not import Node, Electron, or main-process modules into the renderer.
- **REQ-005**: Serve web DLNA operations through an authenticated Node service in the documented Docker deployment. The browser must not issue SSDP multicast or SOAP requests directly.
- **REQ-006**: Require a valid authenticated Feishin user for every DLNA service operation. Do not expose an unauthenticated LAN-wide device-control API.
- **SEC-001**: For this Jellyfin-specific issue, validate the user's existing Jellyfin credential with the selected Jellyfin server before authorizing a backend session; bind the session to the authenticated user and configured server. The backend may contact only the operator-configured `SERVER_URL` or `REMOTE_URL`; reject missing, expired, or invalid credentials and any unconfigured server. Do not claim parity for Navidrome or Subsonic without a separate supported-auth design.
- **SEC-002**: Do not return renderer control URLs, device description URLs, service URLs, stream URLs, or raw server credentials to the browser. Do not log credentials or URL query tokens.
- **SEC-003**: Validate every device identifier against a device discovered by the backend. Do not accept arbitrary control URLs or arbitrary URLs from browser request bodies.
- **SEC-004**: Protect the service against cross-origin requests, CSRF, SSRF, DNS rebinding, path traversal, and request flooding; apply explicit request size, concurrency, timeout, and discovery-rate limits.
- **CON-001**: Browser security prevents the web app from performing general SSDP multicast. Full non-PlayTo parity therefore requires a local backend process with LAN multicast reachability.
- **CON-002**: Document and test the supported Docker network mode. If host multicast cannot be supported on a Docker platform, state that platform as unsupported for web DLNA rather than claiming parity there.
- **CON-003**: Preserve renderer-specific capability behavior. A control that a device does not support must report the same explicit unsupported/error state in both clients; parity does not require hardware to implement unsupported UPnP operations.
- **CON-004**: The current web implementation in `src/renderer/features/player/components/web-cast-button.tsx` and `src/renderer/features/player/audio-player/jellyfin-cast-player.tsx` is Jellyfin PlayTo-only. Replace it with the in-scope non-radio backend transport only after the backend feasibility gate passes; do not ship two competing web DLNA control paths.
- **CON-005**: Mock-only validation is authorized for implementation work. It may verify application logic and negative cases, but cannot satisfy live credential, multicast-container, renderer-control, or real-device release criteria.
- **CON-006**: The web backend is a network service with LAN multicast reachability, unlike the local Electron main process. It must bind client-selected servers to the Docker operator's configured `SERVER_URL` or `REMOTE_URL`; do not accept arbitrary client-supplied server URLs.
- **CON-007**: In Compose, run the DLNA helper only through the opt-in `dlna` profile, with host networking on Linux and a shared `/run/dlna/api.sock` volume. Do not publish a TCP port for the helper; nginx is its only HTTP client.
- **CON-008**: Do not add a renderer-facing media listener until the operator supplies a renderer-reachable base URL and listen port. Keep the authenticated control API Unix-socket-only; expose media bytes only through opaque, expiring, single-purpose tokens.
- **CON-009**: Keep Web authentication origin-scoped. The branch preview's browser profile may persist its own sign-in on port 9182; do not transfer Electron credentials into Web storage or introduce a credential-sharing bridge.
- **CON-010**: Do not add Web DLNA radio support; it is explicitly out of scope. Preserve the existing Electron behavior and continue rejecting arbitrary browser-supplied station URLs.
- **SEC-005**: Speed processing may read only configured-server media URLs. Reject browser-supplied radio station URLs; Web DLNA radio is not implemented or in scope.
- **GUD-001**: Add a parity matrix that maps each in-scope non-radio Electron preload operation to its backend route, renderer transport method, UI surface, and automated test.
- **GUD-002**: Verify playback queue progression, end-of-queue behavior, groups, volume, seek, speaker properties, and failure handling on actual supported renderer hardware before declaring full device parity.
- **PAT-001**: Follow process-boundary rules in `docs/agents/architecture.md`, frontend UI conventions in `docs/agents/frontend.md`, and existing Docker publishing conventions in `.github/workflows/publish-docker.yml` and `.github/workflows/publish-docker-auto.yml`.

### Electron capability inventory

| Capability | Electron preload operations | Web parity requirement |
|-----------|-----------------------------|------------------------|
| Discovery and connection | `discover`, `connect`, `disconnect`, `disconnectPassive` | List, refresh, connect, active disconnect, passive disconnect |
| Playback | `playUrl`, `setNextUrl`, `clearNextUrl`, `play`, `pause`, `stop`, `seek`, `getPosition` | Play current and next URL, progress/state sync, transport controls, seek |
| Volume | `volume`, `mute`, `setGroupMemberVolume`, `setGroupMemberMute` | Coordinator and member volume/mute controls |
| Grouping | `addGroupMember`, `removeGroupMember`, `getGroupState` | Group create, expand, remove member, and reflect live group state |
| Device properties | `getSpeakerProperties`, `setSpeakerProperty` | Read and update bass, treble, loudness, crossfade, LED, and touch controls |
| Radio | `setRadioMode` | Excluded from Web parity by user decision; leave existing Electron behavior unchanged |
| Playback speed | `prepareSpeedFile`, `checkSpeedFile`, `cancelSpeedFile`, `createSpeedProxy`, `destroySpeedProxy` | Preserve speed processing and proxy lifecycle where currently supported |
| UI states | Cast picker plus listeners for discovery, group, transport, volume, track-end, playback, and toast updates | Match idle, loading, connecting, connected, group, group-building, unsupported, failure, and passive-disconnect states |

## 2. Implementation Steps

### Implementation Phase 1

- GOAL-001: Prove the Docker-hosted backend and authentication model can safely provide in-scope non-radio DLNA parity before expanding the web UI or shipping a new network service.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-001 | Create a capability matrix from `src/preload/dlna-player.ts`, `src/renderer/features/player/components/dlna-cast-button.tsx`, `src/renderer/features/player/components/dlna/volume-button.tsx`, `src/renderer/features/player/components/dlna/speaker-properties-button.tsx`, `src/renderer/features/player/components/dlna/group-builder.tsx`, and `src/renderer/features/player/audio-player/engine/dlna-player-engine.tsx`. Include every REQ-001 operation and each idle, loading, connecting, connected, group, group-building, unsupported, and failure UI state. Completion requires every operation to map to one backend action, one renderer transport method, and one test case. | | |
| TASK-002 | Build a bounded Linux Docker proof of concept using the discovery and SOAP logic in `src/main/features/core/dlna/ssdp-discovery.ts` and `src/main/features/core/dlna/soap-client.ts`. Verify SSDP discovery, renderer control, and response flow from a documented host-multicast network configuration without exposing control URLs to the browser. Record exact Docker network settings and supported architectures in `docs/DLNA_WEB_SMOKE_TEST.md`. Completion requires discovery and play/stop to succeed against a real renderer through the container. | | |
| TASK-003 | Prove backend authentication in a test service before adding renderer-control routes. Validate a normal non-admin user credential against the exact `SERVER_URL` or `REMOTE_URL` configured by Docker; reject absent, malformed, expired, wrong-user, and unconfigured-server requests; reject cross-origin and arbitrary-control-URL requests; confirm device URLs and tokens are absent from API responses and logs. Add automated tests alongside the proof-of-concept. | | |
| TASK-004 | Update `docs/adr/0001-dlna-casting-web-client-jellyfin-playto.md` with the phase-1 results and the final backend topology, authentication flow, supported Docker network modes, browser-close behavior, queue ownership, reconnect behavior, concurrent-controller behavior, and limitations. This task depends on TASK-001, TASK-002, and TASK-003. The user authorized mock-only implementation while live access is unavailable: record live credential and actual renderer checks as pending, proceed with implementation and mock tests, and do not claim the release gates passed. If code or security tests reveal the backend path is unsafe or infeasible, set plan status to `On Hold` and stop implementation. | | |

### Implementation Phase 2

- GOAL-002: Extract a reusable, authenticated DLNA Node service while preserving Electron's existing IPC and playback behavior.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-005 | Extract transport-neutral device discovery, SOAP control, and renderer state from `src/main/features/core/dlna/ssdp-discovery.ts` and `src/main/features/core/dlna/soap-client.ts` into `src/server/dlna/`. Keep Electron IPC adapters in `src/main/features/core/dlna/index.ts`; make them call the extracted service. Completion requires existing Electron DLNA IPC contract tests to pass unchanged. | | |
| TASK-006 | Depends on TASK-005. Add an authenticated HTTP API in `src/server/dlna/routes.ts` and `src/server/dlna/auth.ts` for every operation in REQ-001. Resolve the selected server URL only against Docker `SERVER_URL` and `REMOTE_URL`; use opaque device IDs managed by the server, validate all request bodies, enforce per-user authorization and rate limits, and return typed capability/error responses without private renderer URLs. Completion requires one route-level test for each capability-matrix row and negative tests for each SEC-001 through SEC-004 case. | | |
| TASK-007 | Depends on TASK-006. Add a production server entry point at `src/server/index.ts` and build configuration at `tsconfig.server.json`; add package scripts for server build and tests in `package.json`. The server must bind only to the loopback interface behind the web reverse proxy unless the ADR's tested topology requires a different binding. Completion requires the server to start, health-check, and shut down cleanly in automated tests. | | |
| TASK-008 | Depends on TASK-007. Package `src/server/helper-entrypoint.ts` in `Dockerfile`; keep nginx as the default process. Configure `ng.conf.template` to proxy same-origin `/api/dlna/` requests through `/run/dlna/api.sock`. Add an opt-in `dlna-helper` service to `docker-compose.yaml` using Linux host networking and the shared socket volume; pass the same configured `SERVER_URL` and `REMOTE_URL` to web and helper services and publish no helper TCP port. Existing Docker publish workflows build the updated Dockerfile; do not claim multicast support on architectures or engines without live evidence. Verified locally: image build, Compose config, nginx root health before helper startup, malformed-auth HTTP 400 through nginx/UDS, and normal Docker SIGQUIT shutdown with socket cleanup. TASK-008 remains incomplete until supported-platform multicast and real renderer checks pass. | | |

### Implementation Phase 3

- GOAL-003: Route web and Electron DLNA interactions through a shared renderer transport and shared UI without changing playback behavior.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-009 | Extend `src/renderer/features/player/casting/cast-types.ts` and `src/renderer/features/player/casting/cast-transport.ts` to model the in-scope non-radio capability matrix, including device metadata, group state, speaker properties, position, next-URL queueing, and speed operations. Keep transport errors typed and distinguish unsupported, unauthorized, missing-device, and network failures. Completion requires compile-time exhaustive operation coverage and transport contract tests. | | |
| TASK-010 | Depends on TASK-009 and TASK-006. Add `src/renderer/features/player/casting/http-dlna-transport.ts` to call the authenticated same-origin backend routes and adapt results to the transport types. Replace the web-only Jellyfin selection in `src/renderer/features/player/casting/cast-transport.ts`; remove the Jellyfin-only `src/renderer/features/player/casting/jellyfin-playto.ts` path only after all matrix rows have passing backend transport tests. Do not retain simultaneous Jellyfin PlayTo and SOAP web implementations. | | |
| TASK-011 | Depends on TASK-009. Adapt the Electron transport in `src/renderer/features/player/casting/cast-transport.ts` to the in-scope non-radio contract by calling the existing `window.api.dlnaPlayer` methods. Preserve all existing Electron behavior, including radio, without adding Web radio support. Do not alter the preload API or Electron service behavior. Completion requires equivalent contract tests for the Electron adapter and HTTP adapter. | | |
| TASK-012 | Depends on TASK-009, TASK-010, and TASK-011. Refactor `src/renderer/features/player/components/dlna-cast-button.tsx` to render one platform-neutral picker using `CastTransport`; remove the separate `src/renderer/features/player/components/web-cast-button.tsx` after parity tests pass. Reuse existing `DeviceList`, `GroupBuilder`, and `SpeakerPropertiesButton` components for the same discovery, group, connected, refresh, disconnect, and speaker-property states on both clients. | | |
| TASK-013 | Depends on TASK-009, TASK-010, and TASK-011. Refactor `src/renderer/features/player/components/dlna/volume-button.tsx` to use `CastTransport` for single-device volume, mute, group-member volume, and group-member mute. Preserve current shared player state and keyboard/wheel interactions. Completion requires matching behavior for all volume and mute controls in Electron and web tests. | | |
| TASK-014 | Depends on TASK-009, TASK-010, and TASK-011. Connect web playback queue and events in `src/renderer/features/player/audio-player/jellyfin-cast-player.tsx` and `src/renderer/features/player/components/audio-players.tsx` to the in-scope transport contract, including play URL, preloaded next URL, track end/auto-advance, stop, seek, volume, disconnect, and reconnection. Keep `src/renderer/features/player/audio-player/dlna-player.tsx` and `src/renderer/features/player/audio-player/engine/dlna-player-engine.tsx` behavior unchanged for Electron. Completion requires queue-order, state-sync, and error tests for the complete in-scope capability matrix. | | |
| TASK-015 | Depends on TASK-012, TASK-013, and TASK-014. Update `src/i18n/locales/en.json` and every maintained locale to use the same picker labels, help text, unsupported-operation messages, and error messages in both clients. Remove obsolete `dlna.web.*` strings when no call sites remain. Completion requires locale-key parity validation. | | |

### Implementation Phase 4

- GOAL-004: Verify automated feature parity, rendered UI parity, deployment behavior, and actual renderer behavior before declaring completion.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-016 | Depends on TASK-005 through TASK-015. Add unit and HTTP integration tests for every `TASK-001` matrix row in the existing DLNA test files under `src/renderer/features/player/casting/` and new service tests under `src/server/dlna/`. Cover empty discovery, multiple renderers, every control, queue transitions, unsupported operations, auth rejection, server failure, renderer disappearance, and reconnect. Completion requires all cases to pass in CI. | | |
| TASK-017 | Depends on TASK-012 through TASK-015. Extend `e2e/web-smoke.spec.ts` with a deterministic authenticated test fixture that stubs the same-origin DLNA service. Verify cast button visibility, discovery/empty/error states, selection, connected state, group creation/editing, speaker properties, volume/mute, disconnect, and responsive layouts at 1280x800, 390x844, and 320x800. Add matching Electron renderer tests using the same fixture and viewport. Completion requires equivalent accessible names, action order, and screenshot snapshots for matching states across Electron and web. Manual Web captures at 390x844 and 320x800 now exist, but the Web and Electron captures use different renderers and queue states; do not mark this task complete from those captures. | | |
| TASK-018 | Depends on TASK-008 and TASK-014. Extend `docs/DLNA_WEB_SMOKE_TEST.md` with the backend Docker topology and execute its full checklist on actual renderer hardware: discovery, individual/group playback, pause/resume, stop, seek, volume/mute, next/previous, gapless progression, end-of-queue, speaker properties, speed, passive disconnect, browser close, multi-user isolation, concurrent controller, service restart, and network failure. Do not test or add Web radio support. Record device/model, server/plugin versions, Docker engine/network mode, browser, commit, and pass/fail for every in-scope row. Completion requires each supported operation to be observed on hardware; unsupported renderer operations must be recorded with the returned UI error. | | |
| TASK-019 | Depends on TASK-016, TASK-017, and TASK-018. Run `pnpm test:unit`, server tests, `pnpm run typecheck`, `pnpm run build:web`, Electron build, and `pnpm run test:e2e`; verify the production Docker image with `docker compose config`, health checks, same-origin API requests, and the documented host-multicast mode. Completion requires every command and deployment check to pass and no regression in existing Electron DLNA tests. | | |

### Implementation Phase 5

- GOAL-005: Complete the missing media-plane capabilities for speed processing over configured-server media; Web radio is explicitly excluded.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-020 | Add opt-in `DLNA_MEDIA_BASE_URL` and `DLNA_MEDIA_PORT` configuration for a renderer-reachable media listener. Keep control requests on `/run/dlna/api.sock`. Implement opaque, expiring media tokens bound to one authenticated user session and one configured-server source URL; support only the HTTP methods and byte ranges required by renderers. Implemented direct-source proxying, session isolation and active-stream revocation, per-session/global token and request bounds, byte-range forwarding, and rejection of off-origin redirects, with unit coverage. Live renderer access is tracked separately in TASK-018. | ✅ | 2027-01-01 |
| TASK-021 | Depends on TASK-020. Implement helper-side FFmpeg speed processing over the tokenized configured-server media listener. The service validates speed/pitch inputs, caps concurrent jobs, process duration, output size and retained storage, cancels superseded/stopped jobs, and cleans output on expiry, shutdown, and session revocation. Mocked command tests and a real local FFmpeg audio transcode pass. Live renderer playback and cleanup verification remain part of TASK-018; do not claim renderer parity before that gate passes. | ✅ | 2027-01-01 |
| TASK-022 | Keep Web DLNA radio unsupported by explicit user decision. Do not accept station URLs from the browser or weaken the configured-server media check; leave Electron radio behavior unchanged. No radio implementation or resolver work is in scope. | ✅ | 2027-01-01 |
| TASK-023 | Depends on TASK-017, TASK-020, TASK-021, and TASK-022. Run matched Electron/web screenshot and interaction comparisons at 1280x800, 390x844, and 320x800 for picker, connected, group, unsupported, and failure states. Record browser/Electron versions, theme, viewport, and screenshot artifacts in the smoke-test report. Current evidence: mobile layouts were compared at matching dimensions; 320px Web reflow passes. The connected comparison remains incomplete because Electron shows `Büro (Stereo Pair)` with a local queue, while Web discovery did not show Büro and the Web queue was empty. Completion requires same-device, same-queue state comparisons, matching controls/accessibility labels/state transitions, and documented intentional platform differences. | | |
| TASK-024 | Add mobile DLNA controls to the shared responsive player: place `DlnaCastButton` in `mobile-fullscreen-player-header.tsx`; show `DlnaVolumeButton` with its slider in `mobile-fullscreen-player-controls.tsx` only when `usePlaybackType()` is `DLNA`; retain an accessible volume label and 44px header touch targets. Verify typecheck, focused lint, DLNA tests, and Electron/web builds; capture Electron views at 1280x800 and 390x844. Paired web screenshots and a DLNA-active mobile volume screenshot remain part of TASK-017 and TASK-023. | ✅ | 2027-01-01 |
| TASK-025 | Compare the Web device label `Sub (Stereo Pair)` with the Electron reference label `Büro (Stereo Pair)`. Initial read-only inspection found both `src/server/dlna/discovery.ts` and `src/main/features/core/dlna/index.ts` derive a stereo-pair label from the first ZoneGroupMember `ZoneName`; the device-description naming paths are also equivalent. The captured Web discovery response listed `Sub (Stereo Pair)` and `Schlafzimmer (Stereo Pair)`, but not `Büro`. This points to different topology/name input, not a demonstrated formatting-code difference. Do not change group membership, playback, or volume. Completion requires same-time read-only discovery/topology evidence from both clients or an explicit determination that the Electron screenshot is a different renderer. | | |
| TASK-026 | Implement DLNA-specific accessibility and safe-volume fixes: in `src/renderer/features/player/components/dlna/volume-button.tsx`, name the Mantine slider thumb with `thumbProps` and send `setVolume` only for a pending user slider/wheel change; in `src/renderer/features/player/audio-player/jellyfin-cast-player.tsx`, treat initial volume/mute values as baselines so mounting, attaching, or switching devices sends neither command; in `src/renderer/features/player/components/dlna-cast-button.tsx`, use keyboard-operable buttons for stereo-pair rows and high-contrast foreground text for disconnect/remove actions. Unit-test the control-value baseline/change rule. Targeted ESLint, Web typecheck, all 32 casting unit tests, and the production Web build pass. Still verify the rendered slider name, keyboard/focus behavior, and contrast at 1280px and 360px, including connected and discovery states, without invoking renderer controls. The current port-9182 static preview is stale and its DLNA command requests return 401; no live renderer controls were invoked. | | |

## 3. Alternatives

- **ALT-001**: Keep Jellyfin PlayTo as the only web transport. Rejected for full parity because it cannot provide the complete Electron capability surface, including generic SSDP discovery, renderer-specific SOAP features, grouping, and speaker properties.
- **ALT-002**: Perform SSDP and SOAP directly in the browser. Rejected because browser security and networking do not provide general UDP multicast, and renderer SOAP endpoints may not permit browser CORS requests.
- **ALT-003**: Add a second unauthenticated LAN-control service and let the web UI call it directly. Rejected because any LAN client could control speakers and because it would expose renderer control endpoints.
- **ALT-004**: Maintain separate Electron and web picker implementations. Rejected because separate UI trees would continue to drift in layout, interaction states, labels, and failure handling.

## 4. Dependencies

- **DEP-001**: Existing Electron DLNA implementation in `src/main/features/core/dlna/` and its IPC contract in `src/preload/dlna-player.ts`.
- **DEP-002**: Existing renderer-side transport boundary and Jellyfin PlayTo implementation in `src/renderer/features/player/casting/`.
- **DEP-003**: Node.js UDP multicast and HTTP support in the Docker runtime for SSDP and SOAP.
- **DEP-004**: Docker engine/network configuration that provides multicast reachability to the backend container; supported modes are determined by TASK-002.
- **DEP-005**: Existing Jellyfin user authentication and configured server identity, used by the backend authorization flow proven in TASK-003.
- **DEP-006**: Existing Docker build and publish workflows in `.github/workflows/publish-docker.yml` and `.github/workflows/publish-docker-auto.yml`.
- **DEP-007**: Actual DLNA renderer hardware for Phase 4 acceptance; automated mocks do not satisfy renderer behavior validation.

## 5. Files

- **FILE-001**: `src/main/features/core/dlna/ssdp-discovery.ts` - extract reusable SSDP discovery while preserving Electron behavior.
- **FILE-002**: `src/main/features/core/dlna/soap-client.ts` - extract reusable SOAP operations, group, volume, and speaker-property controls.
- **FILE-003**: `src/main/features/core/dlna/index.ts` - retain Electron IPC handlers as adapters to the extracted service.
- **FILE-004**: `src/preload/dlna-player.ts` - contract reference; do not change unless the capability matrix identifies a missing Electron method.
- **FILE-005**: `src/server/index.ts` - new authenticated DLNA service entry point.
- **FILE-024**: `src/server/helper-entrypoint.ts` - start the opt-in helper on its Unix socket and clean up on shutdown.
- **FILE-006**: `src/server/dlna/auth.ts` - new server credential validation, session binding, and authorization.
- **FILE-007**: `src/server/dlna/routes.ts` - new validated HTTP routes for the complete DLNA capability set.
- **FILE-008**: `src/server/dlna/` - new transport-neutral discovery, device registry, SOAP, queue, group, speaker, and playback services.
- **FILE-009**: `tsconfig.server.json` - new TypeScript build configuration for the Node service.
- **FILE-010**: `package.json` - build, test, and runtime scripts for the new service.
- **FILE-011**: `Dockerfile`, `ng.conf.template`, and `docker-compose.yaml` - package, proxy, and configure the service using the verified network topology.
- **FILE-012**: `.github/workflows/publish-docker.yml` and `.github/workflows/publish-docker-auto.yml` - build and publish all supported image architectures.
- **FILE-013**: `src/renderer/features/player/casting/cast-types.ts` and `cast-transport.ts` - define the complete platform-neutral contract.
- **FILE-014**: `src/renderer/features/player/casting/http-dlna-transport.ts` - new browser-to-backend adapter.
- **FILE-015**: `src/renderer/features/player/casting/jellyfin-playto.ts` and `jellyfin-playto.test.ts` - remove the web-only transport only after its complete replacement is verified.
- **FILE-016**: `src/renderer/features/player/components/dlna-cast-button.tsx` and `web-cast-button.tsx` - unify the cast picker and remove duplicate web UI.
- **FILE-017**: `src/renderer/features/player/components/dlna/{device-list,group-builder,speaker-properties-button,volume-button}.tsx` - use the shared transport for identical UI and behaviors.
- **FILE-018**: `src/renderer/features/player/audio-player/jellyfin-cast-player.tsx` and `src/renderer/features/player/components/audio-players.tsx` - adapt the web playback engine to the full DLNA transport.
- **FILE-019**: `src/i18n/locales/*.json` - maintain identical DLNA UI and error translations.
- **FILE-020**: `e2e/web-smoke.spec.ts` and DLNA tests under `src/renderer/features/player/casting/` plus `src/server/dlna/` - automate parity, service, and failure behavior.
- **FILE-021**: `docs/adr/0001-dlna-casting-web-client-jellyfin-playto.md` - document the proven full-parity architecture and its deployment/security constraints.
- **FILE-022**: `docs/DLNA_WEB_SMOKE_TEST.md` - document and record all required real-device checks.
- **FILE-023**: `plan/feature-dlna-web-parity-1.md` - this implementation plan and its phase status.
- **FILE-024**: `src/server/dlna/`, `src/server/index.ts`, `Dockerfile`, and `ng.conf.template` - renderer-reachable media listener, token lifecycle, and bounded FFmpeg speed worker.
- **FILE-025**: `src/renderer/features/player/components/mobile-fullscreen-player-header.tsx`, `mobile-fullscreen-player-controls.tsx`, `mobile-fullscreen-player.module.css`, and `src/renderer/features/player/components/dlna/volume-button.tsx` - responsive DLNA entry point and volume controls.

## 6. Testing

- **TEST-001**: Unit-test each in-scope non-radio public operation listed in `src/preload/dlna-player.ts` against both the HTTP and Electron `CastTransport` adapters.
- **TEST-002**: Test backend authentication for valid non-admin users and rejection of missing, invalid, expired, and wrong-user credentials.
- **TEST-003**: Test authorization isolation across users and configured servers; test rejection of arbitrary URLs, cross-origin requests, SSRF targets, malformed payloads, and rate-limit violations.
- **TEST-004**: Test SSDP discovery, SOAP response parsing, timeout handling, device disappearance, group state, volume, speaker properties, speed operations, and renderer capability errors.
- **TEST-005**: Test web queue order, first-play behavior, gapless next-track setup, track-end behavior, state polling, position sync, queue changes, disconnect, reconnect, and playback failure.
- **TEST-006**: Run Playwright parity assertions at 1280x800 and 390x844 for every picker/player state listed in TASK-017; compare screenshot snapshots from equivalent Electron and web states.
- **TEST-007**: Run fresh-session web E2E, authenticated mocked-backend E2E, `pnpm test:unit`, server tests, `pnpm run typecheck`, `pnpm run build:web`, and Electron build.
- **TEST-008**: Run Docker integration tests for service startup/shutdown, process health, same-origin reverse proxy, authentication, documented multicast networking, and all published architectures.
- **TEST-009**: Complete every hardware row in `docs/DLNA_WEB_SMOKE_TEST.md` on actual renderer devices and retain the recorded model/version/network evidence.
- **TEST-010**: Test the renderer-reachable media listener with session-bound expiring tokens, byte ranges, cancellation, and denial of unconfigured sources.
- **TEST-011**: Verify Web DLNA radio remains unsupported and rejects browser-supplied station URLs.
- **TEST-012**: Compare captured Electron and web interactions/screenshots under fixed theme and viewports; review differences rather than assuming shared components prove visual parity.
- **TEST-013**: Verify the mobile full-screen player exposes the cast picker and a touch-operable DLNA volume slider only during DLNA playback; verify its visible label and accessible value, then compare matching Electron/web screenshots at 390x844.
- **TEST-014**: At 320 CSS px, open the cast picker and verify the popover and its contents reflow without clipping or horizontal scrolling.

## 7. Risks & Assumptions

- **RISK-001**: Host multicast networking is not portable across all Docker platforms. If the phase-1 proof cannot discover and control renderers on a platform, that platform cannot claim web DLNA parity under this deployment model.
- **RISK-002**: Running a Node service beside nginx changes the current single-process static Docker image and requires reliable process supervision, health checks, shutdown handling, and multi-architecture packaging.
- **RISK-003**: Validating Jellyfin credentials for Navidrome/Subsonic does not use the same API. Phase 1 must prove the authorized identity flow separately for each supported server or the plan must explicitly scope the service to servers with a proven flow.
- **RISK-004**: Renderer SOAP implementations differ. Exact control success, seek, group behavior, and end-of-queue behavior cannot be guaranteed across every UPnP device; the shared UI must surface truthful per-device failures.
- **RISK-005**: Extracting Electron's stateful playback and handoff logic may introduce desktop regressions. Keep IPC contracts and Electron behavior tests as gates before switching the web transport.
- **RISK-006**: Screenshot equality can be affected by fonts, viewport, theme, platform rendering, and animation. Use fixed theme, viewport, fonts, and reduced motion; pair screenshot checks with DOM/accessibility and behavior assertions.
- **RISK-007**: Renderers must be able to reach the helper media base URL from the LAN. A container-internal address or Unix socket is not sufficient; deployments without a stable reachable address cannot support helper-generated transcodes.
- **RISK-008**: Radio station URLs are user-configurable and may point to arbitrary hosts. A proxy that accepts them without a trusted station identity or explicit allowlist would turn the helper into an SSRF-capable relay and is not an acceptable parity shortcut.
- **ASSUMPTION-001**: Feature parity means parity with the in-scope non-radio Electron DLNA surface in `src/preload/dlna-player.ts` and its corresponding renderer controls, not radio or additional casting protocols such as AirPlay or Chromecast.
- **ASSUMPTION-002**: Users accept a documented Docker network mode that enables LAN multicast; the browser itself remains an ordinary browser and does not require extensions or special privileges.
- **ASSUMPTION-003**: The existing authenticated server account can be securely bound to a backend session without exposing renderer URLs, arbitrary SOAP targets, or signed stream URLs to the browser.
- **ASSUMPTION-004**: Some device commands may remain unsupported at runtime; parity is the same discoverability, controls, capability reporting, UI states, and error semantics across web and Electron.

## 8. Related Specifications / Further Reading

- `docs/adr/0001-dlna-casting-web-client-jellyfin-playto.md`
- `docs/DLNA_WEB_SMOKE_TEST.md`
- `docs/agents/architecture.md`
- `docs/agents/frontend.md`
- `src/preload/dlna-player.ts`
- `src/main/features/core/dlna/ssdp-discovery.ts`
- `src/main/features/core/dlna/soap-client.ts`
- Docker networking: https://docs.docker.com/engine/network/drivers/host/
- UPnP Device Architecture: https://openconnectivity.org/developer/specifications/upnp-resources/upnp/
