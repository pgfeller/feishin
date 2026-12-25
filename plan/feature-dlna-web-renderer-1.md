---
goal: Add DLNA renderer discovery and playback control to the Docker/web client
version: 1.0
date_created: 2026-12-25
last_updated: 2026-12-25
owner: pgfeller
status: 'Planned'
tags: [feature, dlna, web, docker, jellyfin]
---

# Introduction

![Status: Planned](https://img.shields.io/badge/status-Planned-blue)

Parent issue: [#1](https://github.com/pgfeller/feishin/issues/1) - Add DLNA renderer discovery and playback control to the Docker/web client. Split verdict: **split required**. The issue presents two unproven architectures (Jellyfin server-side DLNA vs standalone backend), so no implementation phase is deterministic until a feasibility spike selects one. This plan gates all implementation on that spike and records the split as sub-issues under `.scratch/dlna-web-renderer/issues/`. No code is authorized before the decision phase completes.

## 1. Requirements & Constraints

- **REQ-001**: Ordinary browser on the documented Docker deployment lists DLNA renderers without Electron; the `if (!isElectron()) return null` guard in `src/renderer/features/player/components/dlna-cast-button.tsx` must be replaced by a transport check, not removed outright.
- **REQ-002**: A user can select a renderer and play Jellyfin music with accurate playback state (play, pause, stop, seek, volume, next/previous where supported; unsupported operations reported clearly).
- **REQ-003**: Multi-track queue progression and end-of-queue behavior are verified on real renderer hardware.
- **REQ-004**: Reload, reconnect, and browser-close behavior matches a documented queue-ownership policy; concurrent-controller behavior is defined and tested.
- **REQ-005**: First release scope is Jellyfin-only unless the decision phase explicitly expands it; Navidrome/OpenSubsonic is out of scope for this plan.
- **REQ-006**: Existing Electron DLNA playback and browser-local playback are not regressed.
- **REQ-007**: Transport abstraction preserves the existing `dlnaPlayer` / `dlnaPlayerListener` surface defined in `src/preload/dlna-player.ts` (discover, connect, disconnect, playUrl, setNextUrl, play, pause, stop, seek, volume, mute, getPosition, group and speaker-property calls, event listeners).
- **REQ-008**: Device discovery accepts compatible `AVTransport:2` / `RenderingControl:2` service URNs, not only the exact `:1` values in `src/main/features/core/dlna/ssdp-discovery.ts`.
- **SEC-001**: No unauthenticated LAN-wide speaker-control API and no shared administrator token delivered to browsers; reuse existing user authentication where possible.
- **SEC-002**: Any new backend enforces authorization, origin/CSRF protection, SSRF-resistant validation of discovered device/control URLs, LAN-scoped network access, and no credential or stream-URL leakage in logs.
- **CON-001**: Docker production stage is static nginx (`Dockerfile`, `ng.conf.template`); it has no running Node backend, so a standalone backend (if selected) is a separate service, not a change to the nginx image.
- **CON-002**: SSDP multicast needs LAN access, commonly Linux host networking; publishing UDP 1900 alone is not a complete solution. Document same-subnet/VLAN, firewall, and renderer-to-media-server reachability.
- **CON-003**: No test runner exists in `package.json` (no `test` script, no vitest/jest). Automated coverage requires introducing a runner (see phase 2) or relying on `pnpm typecheck`, `pnpm build:web`, `pnpm build:electron`, and manual smoke tests.
- **CON-004**: Renderer must fetch audio from a reachable Jellyfin stream URL; HTTPS/mixed-content constraints must be documented for the selected architecture.
- **GUD-001**: Follow `docs/agents/architecture.md` import boundaries: renderer imports `/@/renderer`, `/@/shared`, `/@/i18n` only; Electron-only surfaces gate on `isElectron()` with null checks.
- **GUD-002**: Follow `docs/agents/api.md` for any Jellyfin controller additions (controller, query keys, normalize) and `docs/agents/logging.md` for diagnosable failure paths.
- **GUD-003**: Ponytail/YAGNI: reuse `src/main/features/core/dlna/` logic where audited as reusable; do not add multi-room/group playback or seamless local-to-renderer handoff unless explicitly included in the decision phase.
- **PAT-001**: Follow the existing engine pattern in `src/renderer/features/player/audio-player/engine/dlna-player-engine.tsx` and handoff in `engine/player-handoff.ts` for playback state, rather than inventing a parallel player state store.

## 2. Implementation Steps

### Implementation Phase 1 - Feasibility spike and architecture decision

- GOAL-001: Prove or disprove Jellyfin server-side DLNA control from a browser and record a binding architecture decision before any implementation.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-001 | Jellyfin API spike: against a real Jellyfin instance with the DLNA plugin enabled, enumerate authenticated session/playback APIs for listing DLNA renderer sessions; record endpoint, auth, session-filtering, and permission evidence in `.scratch/dlna-web-renderer/issues/01-jellyfin-feasibility-spike.md` under `## Answer`. Pass criteria: at least one renderer listed and one track played with state updates from a browser context; fail criteria documented if no such API exists or queue/volume/seek cannot be driven. | | |
| TASK-002 | If TASK-001 fails or leaves a required operation unproven, audit standalone-backend extraction: inventory Electron/Node dependencies in `src/main/features/core/dlna/index.ts`, `soap-client.ts`, and `ssdp-discovery.ts` (dgram, http, os, log imports), and record the API surface (HTTP/WebSocket), auth model, and LAN-networking requirements in the same spike file. | | |
| TASK-003 | Record the decision in `docs/adr/` (new ADR following existing ADR format): selected architecture (Jellyfin transport or standalone backend), Jellyfin-only vs broader scope, queue ownership, reload/reconnect/browser-close policy, concurrent-controller policy, and security model. Update the parent issue acceptance criteria checkbox for the spike. Do not start phase 2 until this ADR exists. | | |

### Implementation Phase 2 - Web transport abstraction (Electron parity)

- GOAL-002: Give the renderer a single DLNA transport interface backed by the Electron bridge today and a web backend later, with zero behavior change for desktop.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-004 | Introduce a shared transport interface mirroring the `dlnaPlayer` / `dlnaPlayerListener` surface in `src/preload/dlna-player.ts` (methods plus event listeners), placed under `src/renderer/features/player/` (no `/@/main` imports). Electron implementation delegates to `window.api.dlnaPlayer` / `window.api.dlnaPlayerListener`; web implementation returns an explicit unavailable/unsupported state until phase 3. | | |
| TASK-005 | Migrate `src/renderer/features/player/components/dlna-cast-button.tsx` and `src/renderer/features/player/audio-player/dlna-player.tsx` to the new transport; replace the `isElectron()` render guard with a transport-availability check that keeps the control hidden when no transport exists. Verify Electron discovery, connect, group, and speaker-property flows unchanged. | | |
| TASK-006 | Add a test runner (vitest, web config only) and unit tests for the transport adapter: Electron delegation, web-unavailable state, event subscription/unsubscription, and error propagation. Run `pnpm typecheck`, `pnpm lint-code`, and `pnpm build:electron`. | | |

### Implementation Phase 3 - Selected web transport (exactly one branch)

- GOAL-003: Implement the Jellyfin-backed web transport if the decision phase selects Option A.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-007 | Add Jellyfin controller methods in `src/renderer/api/jellyfin/jellyfin-controller.ts` for DLNA session listing, playback commands, volume/seek, and state polling or events, following `docs/agents/api.md` (query keys, normalize). Map Jellyfin session fields to the transport device/state types in `src/renderer/features/player/components/dlna/types.ts`; handle unsupported operations explicitly. | | |
| TASK-008 | Wire the web transport implementation to the Jellyfin controller; verify stream-URL selection (extension-based decoder hint already handled in `jellyfin-controller.ts`) and mixed-content behavior per CON-004. | | |

- GOAL-004: Implement the standalone DLNA backend service if the decision phase selects Option B (mutually exclusive with GOAL-003).

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-009 | Extract reusable discovery and SOAP logic from `src/main/features/core/dlna/ssdp-discovery.ts` and `soap-client.ts` into a standalone Node service with no Electron imports; accept `AVTransport:2` / `RenderingControl:2` URNs. Keep the Electron main copy working (shared package only if extraction is proven safe). | | |
| TASK-010 | Expose an authenticated HTTP/WebSocket API from the service mirroring the transport interface; implement SEC-001 and SEC-002 (auth, origin/CSRF, SSRF URL validation, LAN scoping, log redaction). Wire the web transport implementation to this API. | | |
| TASK-011 | Add `docker-compose.yaml` service definition with host networking for multicast (or documented alternative), separate from the static nginx frontend service; document network and firewall requirements in the service README section. | | |

### Implementation Phase 4 - Web playback, queue, and reconnection

- GOAL-005: Make web DLNA playback match the documented queue-ownership and state-sync policy end to end.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-012 | Integrate queue progression and end-of-queue behavior in `src/renderer/features/player/audio-player/engine/dlna-player-engine.tsx` using `setNextUrl` / `clearNextUrl` semantics; verify next/previous on the selected transport. | | |
| TASK-013 | Implement reload/reconnect and browser-close behavior per the decision ADR: re-discover, re-attach to the active session, restore or reset queue as specified; test concurrent-controller takeover per REQ-004. | | |
| TASK-014 | Add integration tests for transport adaptation, discovery/session mapping, commands, state synchronization, and failure modes (renderer offline, SOAP/HTTP error, session expired). Include a real-device smoke-test checklist in `.scratch/dlna-web-renderer/issues/06-web-playback-queue-reconnection.md`. | | |

### Implementation Phase 5 - Security, Docker docs, and regression

- GOAL-006: Prove security and deployment readiness and confirm no regression to Electron or local playback.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-015 | Negative security tests: unauthenticated requests, cross-origin requests, SSRF-shaped device/control URLs, and token-leak checks in logs for the selected web path. Fix findings before closing. | | |
| TASK-016 | Update `Dockerfile` / `ng.conf.template` / `docker-compose.yaml` only if the selected architecture needs them (proxy or service wiring); update `README.md` Web and Docker section with network requirements, security, supported backends, and known renderer limitations. | | |
| TASK-017 | Reconcile implemented behavior with `specs/002-music-playback/spec.md` and `specs/003-client-surfaces/spec.md` (living specs, per `docs/agents/issue-tracker.md`); add a mermaid architecture diagram to the ADR or README showing browser, backend, and renderer boundaries and data flow. | | |
| TASK-018 | Regression pass: `pnpm build:web`, `pnpm build:electron`, `pnpm lint`, Electron DLNA playback on a real device, and browser-local playback. Close parent issue #1 only when all its acceptance criteria are checked or explicitly deferred with rationale. | | |

## 3. Alternatives

- **ALT-001**: Implement everything in one pass without a spike. Rejected: Option A is explicitly unverified, and building a standalone backend first risks duplicating work if Jellyfin APIs suffice.
- **ALT-002**: Host-network the existing Docker image and expose Electron logic. Rejected: the production image is static nginx with no Node backend; Docker networking alone cannot add the missing runtime.
- **ALT-003**: Enable Jellyfin's DLNA plugin and treat it as the feature. Rejected: Jellyfin discovery does not give Feishin a UI, queue, or state sync; issue operational evidence shows discovery without Feishin control.
- **ALT-004**: Build the standalone backend first, Jellyfin transport later. Rejected for phase 1: the issue recommends the Jellyfin spike first because it may eliminate the backend entirely; the decision phase can still select Option B.
- **ALT-005**: Ship multi-room/group playback in the first release. Rejected: explicitly optional follow-up; existing group code is Electron-only evidence, not a web requirement.

## 4. Dependencies

- **DEP-001**: A Jellyfin server with the DLNA plugin installed and at least one real DLNA renderer on the same LAN for spike and hardware tests.
- **DEP-002**: Existing Electron DLNA code as the reuse baseline: `src/main/features/core/dlna/`, `src/preload/dlna-player.ts`, `src/renderer/features/player/components/dlna/`.
- **DEP-003**: `docs/agents/api.md` for Jellyfin controller patterns and `docs/agents/architecture.md` for process boundaries.
- **DEP-004**: vitest (to be added in phase 2) for automated transport and integration tests; none exists today.

## 5. Files

- **FILE-001**: `plan/feature-dlna-web-renderer-1.md` - this plan.
- **FILE-002**: `.scratch/dlna-web-renderer/issues/01-jellyfin-feasibility-spike.md` through `07-security-docker-docs-regression.md` - split sub-issues, one file per ticket.
- **FILE-003**: `docs/adr/` - new architecture decision record created in phase 1.
- **FILE-004**: `src/renderer/features/player/` - new DLNA transport interface and web/Electron implementations (phase 2-3).
- **FILE-005**: `src/renderer/features/player/components/dlna-cast-button.tsx` - guard and transport migration.
- **FILE-006**: `src/renderer/api/jellyfin/jellyfin-controller.ts` - Jellyfin DLNA session/playback methods (Option A only).
- **FILE-007**: Standalone DLNA service extracted from `src/main/features/core/dlna/` (Option B only).
- **FILE-008**: `Dockerfile`, `ng.conf.template`, `docker-compose.yaml`, `README.md` - deployment and documentation updates (phase 5).
- **FILE-009**: `specs/002-music-playback/spec.md`, `specs/003-client-surfaces/spec.md` - living spec reconciliation.

## 6. Testing

- **TEST-001**: Unit tests for the transport adapter (Electron delegation, web-unavailable, subscriptions, errors) - phase 2.
- **TEST-002**: Integration tests for discovery/session mapping, commands, state sync, and failure modes - phase 4.
- **TEST-003**: Negative security tests for the new web path (auth, origin/CSRF, SSRF, log redaction) - phase 5.
- **TEST-004**: Real-device smoke tests: discovery, play/pause/stop/seek/volume, next/previous, queue progression, end-of-queue, reload/reconnect, concurrent controller - phases 1, 4, 5.
- **TEST-005**: Regression: `pnpm typecheck`, `pnpm lint`, `pnpm build:web`, `pnpm build:electron`, Electron DLNA playback, browser-local playback - phase 5.

## 7. Risks & Assumptions

- **RISK-001**: Jellyfin DLNA APIs may not expose queue, seek, or volume control reliably; the spike must fail loudly rather than assume success. Mitigation: explicit pass/fail criteria in TASK-001.
- **RISK-002**: Renderers vary (DIDL-Lite metadata, duration/seek, MIME, transcoding, version-2 services); desktop code is evidence, not proof. Mitigation: real-device tests and URN version tolerance.
- **RISK-003**: Standalone backend extraction may entangle Electron-specific state in `src/main/features/core/dlna/index.ts` (2301 lines). Mitigation: audit before estimating; keep Electron copy intact until proven.
- **RISK-004**: Multicast in Docker is environment-specific (host networking, VLAN, firewall). Mitigation: document requirements; do not claim UDP 1900 publishing suffices.
- **ASSUMPTION-001**: Jellyfin-only first release is acceptable (issue states Navidrome/OpenSubsonic is a separate scope decision).
- **ASSUMPTION-002**: At least one compatible renderer is available for testing during the spike; without hardware, only mock-renderer automated tests are possible and the decision is provisional.

## 8. Related Specifications / Further Reading

- Parent issue: https://github.com/pgfeller/feishin/issues/1
- `docs/agents/issue-tracker.md` - local sub-issue conventions (`.scratch/<feature>/issues/`)
- `docs/agents/architecture.md` - process boundaries and `window.api` rules
- `docs/agents/api.md` - server library data layer
- `docs/agents/frontend.md` - renderer UI, Zustand, i18n patterns
- `docs/agents/logging.md` - logging for diagnosable paths
- `specs/002-music-playback/spec.md`, `specs/003-client-surfaces/spec.md` - living specs to reconcile
- Upstream v1.17.0 evidence cited in parent issue: Dockerfile, `ng.conf.template`, `src/renderer/features/player/components/dlna-cast-button.tsx`, `src/preload/index.ts`, `src/main/features/core/dlna/ssdp-discovery.ts`
