# 0001. DLNA casting in the Docker/web client

- Status: Accepted
- Date: 2026-12-30
- Issue: pgfeller/feishin#13

## Context

Electron performs SSDP discovery and SOAP renderer control in the main
process behind `window.api.dlnaPlayer`. The Docker image serves the web build
with nginx. Browsers cannot perform general SSDP multicast and may not send
SOAP requests to renderer endpoints because of browser networking and CORS
restrictions. Jellyfin PlayTo provides a useful but incomplete web path; it
does not expose the Electron-specific queue, group, radio, speaker-property,
and speed capabilities.

## Decision

Use an authenticated Node DLNA helper as the web client's renderer transport.
The helper performs SSDP and SOAP outside the browser. The browser calls only
same-origin HTTP control routes; the helper's control API exposes no TCP
listener. The optional renderer media listener is configured separately via
`DLNA_MEDIA_BASE_URL`, `DLNA_MEDIA_PORT`, and `DLNA_MEDIA_BIND` (default
`0.0.0.0`); operators must firewall it to the trusted LAN.

In the documented Linux Docker Compose deployment:

- Keep nginx in the normal bridge-networked Feishin service.
- Run the helper as an opt-in `dlna` profile service with host networking, so
  it can reach SSDP multicast on the host LAN.
- Share `/run/dlna/api.sock` between the services. The helper listens on the
  Unix socket and nginx proxies `/api/dlna/` to it.
- Configure the same operator-owned `SERVER_URL` and `REMOTE_URL` for the
  web service and helper. The backend accepts only those configured origins.
- Do not publish a TCP port for the helper. Docker Desktop and other
  non-Linux modes are not supported for DLNA until multicast is verified.

The backend authenticates the signed-in Jellyfin user against the configured
server, issues an opaque in-memory session cookie, and scopes discovered
opaque device IDs to that session. It does not expose credentials, renderer
control URLs, service URLs, or signed stream URLs to the browser. The renderer
may receive media URLs that are validated as belonging to the configured
server.

The web player store remains the source of truth for queue order and current
track. The renderer receives current and next media URLs through the helper;
the helper does not own Feishin's user queue. The web client polls renderer
state and reflects it into the player store. Closing the browser must not stop
renderer playback. Restarting the helper invalidates in-memory sessions and
requires web reauthentication and rediscovery.

Electron remains on its existing IPC and local SSDP/SOAP path. The web client
now uses the helper for its shared cast picker, playback, group controls,
volume, speaker properties, and speed changes. This is intentionally a partial
integration, not full parity: radio playback, all
handoff/end-of-queue behavior, live event-equivalent updates, and visual E2E
comparison remain outstanding. Keep the helper path as the web transport;
do not fall back to a second Jellyfin PlayTo control path.

Sonos discovery mirrors Electron's topology enrichment: query
`GetZoneGroupState`, use `ChannelMapSet` without `HTSatChanMapSet` to identify a
stereo-pair group, and merge only topology members already discovered by SSDP.
This avoids manufacturing control targets from topology-only UUIDs.

The helper architecture can support the remaining media features, but its
current Unix-socket control API is not a renderer-accessible media endpoint.
An optional separate media listener now provides byte-range streaming through
opaque expiring tokens bound to one authenticated session and one
configured-server source URL. Operators must configure a renderer-reachable
`DLNA_MEDIA_BASE_URL` and matching `DLNA_MEDIA_PORT`; the control API remains
Unix-socket-only. The relay also supports helper-side FFmpeg speed processing, bounded by job
count, runtime, output size, and retained storage. Jobs read configured-server
media through a session-bound media token, return a second opaque file token
for renderer playback, and cancel on supersession, stop, session revocation,
or helper shutdown. A local FFmpeg integration test covers the transcode and
file relay; actual renderer playback remains unverified.
Web DLNA radio is unsupported by default: Feishin's radio records expose
user-configured `InternetRadioStation.streamUrl` values, not trusted provider
station identifiers. Never send those URLs to the helper or relax its
configured-server media URL check. Enable radio only after adding an
authenticated station-ID resolver or finite operator host allowlist with
redirect and address validation.

Visual parity is plausible because the cast picker and control components are
shared, but reuse is not proof: compare matching browser and Electron states at
fixed desktop and mobile viewports before claiming parity. Hardware-specific
UPnP limitations remain runtime capability differences, not grounds to claim
the feature is fully verified.

## Verification status

Mock tests cover configured-server authentication, session isolation,
discovery parsing, SOAP transport, basic playback commands, and rejection
paths. A local Docker image build, Compose configuration check, nginx health
check, same-origin request through the Unix socket, and graceful helper
shutdown with socket cleanup have passed. Host-side SSDP discovery found seven
renderer endpoints and the helper's topology reader consolidated two Sonos
entries as stereo pairs. An isolated host-network helper plus localhost-only
web container then verified authenticated discovery through nginx and the Unix
socket, and the web picker displayed the pair entry. The Compose helper now
explicitly runs `node /app/out/server/helper-entrypoint.js`. A user-assisted
live check on the selected `Büro (Stereo Pair)` used the web volume slider to
change the renderer from 12% to 3%, confirmed 3% by state read-back, and
restored 12%; the renderer remained paused and playback was not started. This
verifies volume control and read/restore for this pair only. Remaining
real-device controls and visual comparison remain unverified.

The helper is integrated into the web UI for discovery, selection, playback,
queue-next setup, group controls, volume, speaker properties, and playback
speed processing. Automated tests, a local FFmpeg media-relay integration test,
and a production web build pass locally, with the web build requiring a 4 GiB
Node heap in this environment. Radio, some playback handoff/end-of-queue
behavior, live event-equivalent updates, matched visual E2E tests, and all
live credential/multicast/renderer checks remain incomplete. The helper-based
design has no inherent browser restriction preventing parity; the media
listener and speed transcode are implemented but not yet verified with a
renderer. Radio is intentionally unsupported until its trusted source mechanism
is implemented; live multicast checks remain open.

## Consequences

- Full web DLNA requires the helper profile and a Linux Docker Engine host
  whose host network can reach the renderer multicast domain.
- Web DLNA is scoped to Jellyfin until another server type has a proven,
  user-scoped authentication design.
- Renderer capabilities vary. Unsupported controls must surface explicit
  capability or operation errors rather than report success.
- The Compose and Docker checks validate the process boundary only; the
  deployment and renderer smoke checklist remains a release gate.
