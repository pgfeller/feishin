---
title: "Jellyfin SDK layer: adopt @jellyfin/sdk, generate our own client, or keep hand-written"
category: "API Integration"
status: "🟢 Complete"
priority: "High"
timebox: "1 week"
created: 2026-12-25
updated: 2026-12-25
owner: "pgfeller"
tags: ["technical-spike", "api-integration", "jellyfin", "dlna", "sdk"]
---

# Jellyfin SDK layer: adopt @jellyfin/sdk, generate our own client, or keep hand-written

## Summary

**Spike Objective:** Decide whether Feishin's Jellyfin communication should move to the official TypeScript SDK (`@jellyfin/sdk`), to a client generated in-repo from the Jellyfin OpenAPI spec (the openHAB binding model), or stay hand-written as it is today - and what each option costs the existing architecture.

**Why This Matters:** Phase 1 (ADR-0001) selected Jellyfin PlayTo as the DLNA web transport, which adds a new set of Sessions/playstate calls. Whether those calls go through a typed SDK layer affects auth handling, version support, and how much of the 2,269-line controller is rewritten. The decision also gates how far the hand-written Zod schemas in `jellyfin-types.ts` are maintained.

**Timebox:** 1 week (research only; no code was changed).

**Decision Deadline:** Before Phase 2 DLNA implementation starts, so the PlayTo calls land in the right layer.

## Research Question(s)

**Primary Question:** Should Feishin adopt the official Jellyfin TypeScript SDK, generate its own OpenAPI client, or keep the current hand-written ts-rest contract?

**Secondary Questions:**

- What does the official SDK actually cover (Sessions/PlayTo, auth, WebSocket, discovery)?
- How does the openHAB binding's generated-client-plus-hand-written-layer model work, and what does it not cover?
- What breaks or survives if the transport layer is replaced: contract, Zod schemas, controller, normalize, query keys, 401 handling, multi-server auth?
- Does the SDK's Jellyfin 12.x target break Feishin's older-server support?

## Investigation Plan

### Research Tasks

- [x] Audit the current Jellyfin layer (contract, axios client, auth header, controller, normalize).
- [x] Identify the official SDK, its versioning, and its generated-client layout.
- [x] Verify Sessions/playstate/PlayTo coverage and auth header handling in the SDK.
- [x] Audit the openHAB binding generation pipeline and its hand-written layer.
- [x] Compare current vs proposed communication flows with diagrams.
- [x] Document findings and recommendation.

### Success Criteria

**This spike is complete when:**

- [x] Current and proposed communication flows are documented with diagrams.
- [x] Migration impact per layer is assessed.
- [x] A clear recommendation is documented.
- [ ] No proof of concept was built: no live Jellyfin instance is available in this environment, so SDK runtime behavior against a real server is unproven (same limitation as the Phase 1 spike).

## Technical Context

**Related Components:** `src/renderer/api/jellyfin/jellyfin-api.ts` (ts-rest contract + axios client, 584 lines), `src/shared/api/jellyfin/jellyfin-types.ts` (hand-written Zod, 991 lines), `src/renderer/api/jellyfin/jellyfin-controller.ts` (`JellyfinController`, 2,269 lines, 65 `jfApiClient` call sites), `src/shared/api/jellyfin/jellyfin-normalize.ts` (509 lines), `src/renderer/api/controller.ts` (facade picking backend by `ServerType`), `docs/agents/api.md` (layering rules), `docs/adr/0001-dlna-web-jellyfin-transport.md` (PlayTo decision, live gate still open).

**Dependencies:** Phase 2 DLNA implementation depends on this decision; the ADR's live gate (real Jellyfin with DLNA plugin) still blocks Phase 2 regardless.

**Constraints:**

- Renderer imports only `/@/renderer`, `/@/shared`, `/@/i18n` (`docs/agents/architecture.md`); an SDK must be usable from the renderer bundle.
- Multi-server: the controller takes `apiClientProps.server` per call and picks local/remote URL per request; auth is a per-server `credential` in the auth store, plus a global `deviceId`.
- Feishin supports Jellyfin 10.x servers: the controller gates features on `10.9.0` and `10.0.0` (`VERSION_INFO`); no Jellyfin 12 support is claimed anywhere.
- The `401` interceptor in `jellyfin-api.ts` clears the current server's credential and calls `authenticationFailure`; any replacement must preserve that behavior.
- "The OpenAPI jellyfin plugin" is interpreted here as two things the user may have meant: (a) `jellyfin/jellyfin-plugin-dlna` (the DLNA plugin, already researched for ADR-0001) and (b) the OpenAPI-generator pipeline used by the openHAB binding. This spike covers (b) for the SDK question and reuses (a) only for PlayTo endpoint facts.

## Research Findings

### Investigation Results

#### Current implementation (actual)

No SDK or generated client exists. `package.json` has no Jellyfin dependency (only a `"jellyfin"` keyword). The stack is:

```mermaid
flowchart TD
    subgraph renderer["Renderer process"]
        FE["Feature / hook<br/>(api.controller.*)"]
        FAC["api.controller facade<br/>picks backend by ServerType"]
        CTRL["JellyfinController<br/>jellyfin-controller.ts (2269 lines)"]
        CLIENT["jfApiClient<br/>ts-rest initClient + custom axiosClient<br/>jellyfin-api.ts (584 lines)"]
        NORM["jellyfin-normalize.ts<br/>normalize to domain types"]
        ZOD["jfType (Zod)<br/>jellyfin-types.ts (991 lines)"]
        STORE["useAuthStore<br/>per-server credential + deviceId"]
    end
    CTRL --> CLIENT
    CLIENT -->|validateResponse against contract schema| ZOD
    CTRL --> NORM
    CLIENT -->|Authorization: MediaBrowser ... Token="..."<br/>401 interceptor clears credential| STORE
    CLIENT -->|"GET/POST .../Items, /Users, /Sessions"| SERVER["Jellyfin server"]
```

Key facts:

- The contract is a hand-written `initContract` router with 98 endpoints; request/response shapes come from the hand-written `jfType` Zod schemas.
- `createAuthHeader()` builds `MediaBrowser Client="Feishin", Device="...", DeviceId="...", Version="..."`; `jfApiClient` appends `, Token="..."` from the server credential. It sets `Authorization` only (no `X-Emby-Authorization`).
- The shared axios instance sets `qs` `arrayFormat: 'repeat'` serialization, an `AbortSignal` passthrough, and the 401 interceptor.
- The controller is a thin mapping layer: it calls `jfApiClient(apiClientProps).<endpoint>({ body, params, query })`, checks `res.status`, and returns raw `res.body` or a normalized shape. 65 call sites.
- Normalize is separate and backend-specific (`jellyfin-normalize.ts`); domain types in `src/shared/types/domain-types.ts` and query keys in `src/renderer/api/query-keys.ts` are backend-agnostic.

#### Official SDK: `@jellyfin/sdk` (jellyfin/jellyfin-sdk-typescript)

- Package `@jellyfin/sdk` 1.0.2 (2026-10-23), MPL-2.0, ESM (`"type": "module"`), peer dependency `axios ^1.12.0` - compatible with Feishin's `axios ^1.17.0`. The SDK's generated client is built by `openapi-generator-cli` from a bundled `openapi.json`, then bundled with Rollup.
- Versions are Jellyfin-tied: 1.0.x targets Jellyfin 12.x, 0.13.0 targets 10.11.x, 0.12.0 targets 10.11.x, 0.11.0 targets 10.10.x. Current `master` declares `API_VERSION = '12.4.0'`, `MINIMUM_VERSION = '10.10.0'`.
- Usage: `new Jellyfin({ clientInfo, deviceInfo })`, `jellyfin.createApi(basePath, accessToken, axiosInstance?)`, typed helpers like `getSessionApi(api)`, `getLibraryApi(api)`, `getAuthenticationApi(api)`. Auth state lives in the `Api` instance (`api.update({ accessToken })`); the SDK accepts a custom axios instance, so Feishin's 401 interceptor can be carried over.
- Sessions coverage is complete for PlayTo: `getSessions(controllableByUserId, ...)`, `play(sessionId, playCommand, itemIds, ...)`, `sendPlaystateCommand(...)`, `sendGeneralCommand(...)`, plus `postCapabilities`/`postFullCapabilities` and playback reporting. The `SessionApi` helper is augmented to clear the access token on `reportSessionEnded`.
- Auth header format matches Feishin's: `getAuthorizationHeader` emits `MediaBrowser Client="...", Device="...", DeviceId="...", Version="...", Token="..."` in the same `Authorization` header. Feishin's `createAuthHeader` is the same construction with `Client="Feishin"`.
- The SDK also ships a WebSocket service (`src/websocket`) and SSDP/HTTPS discovery (`src/discovery`), neither of which Feishin uses today; both would be new surface, not replacements.
- Maintenance: stable releases are infrequent (0.12.0 on 2025-10-21, 0.13.0 on 2025-10-28, then 1.0.0 on 2026-09-11); the `unstable` dist-tag publishes daily snapshots. A 1.0.x pin means Jellyfin 12.x; older servers need the 0.13.0 line, i.e. two SDK majors in flight if Feishin keeps supporting 10.x.

#### openHAB binding (generated client + hand-written layer)

- Generated client: 432 Java files under `bundles/org.openhab.binding.jellyfin/src/3rdparty/.../gen/current/` (API classes + `model/`), generated by `tools/generate-sources/scripts/generate.sh` with Docker `openapitools/openapi-generator-cli` (`java` generator, `native` library, Jackson, `java8` dates), with a preprocessing pass that fixes a malformed `TranscodingInfo.TranscodeReasons` schema (present in 10.11.3+) and sorts enums, then `sed` post-processing and `spotless:apply`. Only Jellyfin 10.11.6 is pinned (`current` alias); legacy aliases are commented out.
- Hand-written layer: `src/main/java/.../internal/` (`api`, `config`, `discovery`, `events`, `handler`, `server`, `types`, `util`). The generated client does not cover the binding's own concerns: `ApiClientWrapper` extends the generated `ApiClient` only to customize the default `ObjectMapper`; `ApiClientFactory` builds clients per server config; `handler`/`server`/`types` map Jellyfin payloads to openHAB items/channels.
- Lesson: the generated client replaced only the wire layer. Every binding-specific mapping, auth lifecycle, and event handling stayed hand-written, and the generator pipeline itself is a maintenance commitment (spec preprocessing, Docker, post-processing patches).

### Prototype/Testing Notes

No prototype was run. No live Jellyfin instance is available, and installing the SDK for a compile-only check would not prove the things that matter (auth against a real server, 401 flow, Jellyfin 10.x vs 12.x endpoint drift). The recommendation below is therefore evidence-based on source inspection, not runtime validation.

### External Resources

- Official SDK: https://github.com/jellyfin/jellyfin-sdk-typescript (npm: `@jellyfin/sdk`)
- openHAB binding: https://github.com/openhab/openhab-addons/tree/main/bundles/org.openhab.binding.jellyfin
- Generation script: `tools/generate-sources/scripts/generate.sh` in the openHAB repo
- Jellyfin DLNA plugin (PlayTo): https://github.com/jellyfin/jellyfin-plugin-dlna
- Phase 1 decision: `docs/adr/0001-dlna-web-jellyfin-transport.md`

## Decision

### Recommendation

Keep the hand-written ts-rest contract for now. Do not adopt `@jellyfin/sdk` and do not generate an in-repo client. Add the PlayTo calls (Phase 2) as new contract endpoints in `jellyfin-api.ts` plus controller methods, reusing `createAuthHeader`, the 401 interceptor, and `jellyfin-normalize.ts`.

Revisit only if one of these triggers fires:

1. The contract surface grows well beyond the current 98 endpoints (e.g. full library/admin coverage), making hand-maintained Zod the bottleneck.
2. A live-server test proves the SDK's `SessionApi` handles Feishin's auth/401/multi-server flow without adapter code - i.e. the Phase 1 live gate doubles as the SDK validation.
3. Feishin drops Jellyfin 10.x support and moves to Jellyfin 12.x, removing the two-majors problem.

If a switch is later justified, prefer adopting `@jellyfin/sdk` over generating our own: the openHAB pipeline shows generation is a standing maintenance cost (spec fixes, Docker generator, post-processing), and the official SDK already includes the auth-header shape, Sessions coverage, and an injectable axios instance that Feishin needs.

### Rationale

- The SDK's value is the wire layer; Feishin's controller, normalize, domain types, and query keys are the actual product logic and survive either way. A switch rewrites `jellyfin-api.ts` and the 65 `jfApiClient` call sites, deletes the 991-line hand-written Zod file, and re-proves auth and 401 behavior - for a layer that is already working.
- The versioning model is the decisive blocker: 1.0.x is Jellyfin 12.x only, while Feishin gates features on 10.9.0/10.0.0 and users run 10.x. Pinning 0.13.0 (10.11.x) strands the app on a stale API surface (no 10.10/10.9 endpoints, no Jellyfin 12 endpoints) and forces a second migration when 12.x becomes the floor.
- Auth is not a differentiator: the SDK's `getAuthorizationHeader` is byte-for-byte the same `MediaBrowser ... Token="..."` construction Feishin already has, and both set `Authorization` only.
- WebSocket and discovery in the SDK are unused features today; the ADR deliberately polls `GET /Sessions` for PlayTo state, so they do not justify adoption now.
- Generating our own client is strictly worse than adopting the SDK: same generated-code maintenance as openHAB (preprocessing, generator drift, committed generated files), without the SDK's `Api`/websocket/discovery layer or upstream fixes.

### Implementation Notes

Current state:

```mermaid
flowchart LR
    FE["Feature"] --> FAC["api.controller facade"]
    FAC --> CTRL["JellyfinController"]
    CTRL -->|"jfApiClient(...).endpoint"| CLIENT["ts-rest contract + axiosClient"]
    CLIENT -->|"validateResponse"| ZOD["jfType (Zod, hand-written)"]
    CLIENT --> SRV["Jellyfin server"]
    CTRL --> NORM["jellyfin-normalize"]
```

Proposed SDK state (only if a trigger fires):

```mermaid
flowchart LR
    FE["Feature"] --> FAC["api.controller facade"]
    FAC --> CTRL["JellyfinController (rewritten call sites)"]
    CTRL -->|"getSessionApi(api).play(...) etc."| SDK["@jellyfin/sdk Api instance<br/>(per server, injectable axios)"]
    SDK -->|"generated SessionApi / LibraryApi"| SRV["Jellyfin server"]
    SDK --> INT["401 interceptor on injected axios<br/>(unchanged behavior)"]
    CTRL --> NORM["jellyfin-normalize (unchanged)"]
    CTRL --> DM["domain types / query keys (unchanged)"]
```

Migration impact if switched:

| Layer | Impact |
|---|---|
| `jellyfin-api.ts` (contract + axios client) | Deleted or shrunk to a thin `Api`-instance factory; `createAuthHeader` replaced by SDK `clientInfo`/`deviceInfo`; `validateResponse` against Zod replaced by generated TS types (no runtime validation). |
| `jellyfin-types.ts` (Zod) | Deleted. Generated models replace it; runtime validation of server payloads is lost unless re-added. |
| `jellyfin-controller.ts` | All 65 call sites rewritten to SDK helpers; `VERSION_INFO` gating (10.9.0/10.0.0) must be re-expressed against SDK version lines. |
| `jellyfin-normalize.ts`, domain types, query keys, features | Unchanged - they consume controller output, not the transport. |
| Auth / 401 | Preserved only if the injected axios instance carries the existing interceptor and `api.update({ accessToken })` is wired to the auth store. |
| Multi-server | SDK is per-`Api`-instance; needs a per-server cache keyed like the current `apiClientProps.server` flow. |
| Version support | 1.0.x = Jellyfin 12.x only; 0.13.0 = 10.11.x only. Supporting both majors is two SDK versions in `package.json`. |
| WebSocket / discovery | Available but unused; do not adopt speculatively. |

### Follow-up Actions

- [ ] Phase 2: add PlayTo contract endpoints (`getSessions`, `play`, `sendPlaystateCommand`) to `jellyfin-api.ts` and controller methods, following ADR-0001. Still gated on the ADR live gate.
- [ ] When a live Jellyfin test instance is available, validate the SDK's `SessionApi` auth/401/multi-server behavior as the trigger check in the recommendation.
- [ ] Revisit this spike if Feishin drops Jellyfin 10.x support.
- [ ] Update `docs/agents/api.md` only if the layering changes (it does not under this decision).

## Status History

| Date       | Status         | Notes                                              |
| ---------- | -------------- | -------------------------------------------------- |
| 2026-12-25 | 🟡 In Progress | Research commenced                                 |
| 2026-12-25 | 🟢 Complete    | Recommendation: keep hand-written contract; adopt SDK only on trigger |

---

_Last updated: 2026-12-25 by pgfeller_
