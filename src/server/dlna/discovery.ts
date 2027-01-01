import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';

import type { DlnaDevice } from '../../shared/dlna/soap-client.ts';

import { getZoneGroupState } from '../../shared/dlna/soap-client.ts';

const MEDIA_RENDERER_URN = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AV_TRANSPORT_URN = 'urn:schemas-upnp-org:service:AVTransport:1';
const RENDERING_CONTROL_URN = 'urn:schemas-upnp-org:service:RenderingControl:1';
const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const MAX_DESCRIPTION_BYTES = 512 * 1024;
const MAX_DEVICES = 64;
const MAX_CONCURRENT_DESCRIPTIONS = 16;

export function consolidateSonosTopology(devices: DlnaDevice[], topology: string): DlnaDevice[] {
    const groups = topology.match(/<ZoneGroup\b[^>]*>[\s\S]*?<\/ZoneGroup>/g) ?? [];
    if (groups.length === 0) return devices;

    const deviceById = new Map(devices.map((device) => [device.id, device]));
    const groupedIds = new Set<string>();
    const groupEntries: DlnaDevice[] = [];

    for (const group of groups) {
        const openingTag = /^<ZoneGroup\b([^>]*)>/.exec(group);
        const coordinatorUuid = openingTag && getAttribute(openingTag[1], 'Coordinator');
        if (!coordinatorUuid) continue;

        const coordinatorId = `uuid:${coordinatorUuid}`;
        const members: DlnaDevice[] = [];
        let allMembersDiscovered = true;
        for (const match of group.matchAll(/<ZoneGroupMember\b([^>]*)\/?>/g)) {
            const uuid = getAttribute(match[1], 'UUID');
            const member = uuid ? deviceById.get(`uuid:${uuid}`) : undefined;
            if (!member) {
                allMembersDiscovered = false;
                break;
            }
            members.push(member);
        }

        const coordinator = deviceById.get(coordinatorId);
        if (!allMembersDiscovered || members.length < 2 || !coordinator) continue;

        const stereoPair = /\bChannelMapSet=/.test(group) && !/\bHTSatChanMapSet=/.test(group);
        for (const member of members) groupedIds.add(member.id);

        if (stereoPair) {
            const firstMember = /<ZoneGroupMember\b([^>]*)\/?>/.exec(group);
            const pairName =
                firstMember && getAttribute(firstMember[1], 'ZoneName')
                    ? decodeXml(getAttribute(firstMember[1], 'ZoneName'))!
                    : coordinator.name;
            groupEntries.push({
                ...coordinator,
                isPair: true,
                name: `${pairName} (Stereo Pair)`,
            });
        } else {
            const sortedMembers = [
                coordinator,
                ...members.filter((member) => member.id !== coordinatorId),
            ];
            groupEntries.push({
                ...coordinator,
                groupCoordinatorId: coordinatorId,
                groupMembers: sortedMembers,
                name: `Group (${sortedMembers.length})`,
            });
        }
    }

    if (groupEntries.length === 0) return devices;
    return [...devices.filter((device) => !groupedIds.has(device.id)), ...groupEntries];
}

export async function discoverDlnaDevices(timeoutMs = 5000): Promise<DlnaDevice[]> {
    return enrichDevicesWithTopology(await discoverSsdpDevices(timeoutMs));
}

export async function discoverSsdpDevices(timeoutMs = 5000): Promise<DlnaDevice[]> {
    const locations = new Map<string, string>();
    const sockets = await Promise.all(
        getLocalIpv4Addresses().map((address) => createSocket(address, locations)),
    );
    await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, timeoutMs - 500)));

    for (const socket of sockets) {
        try {
            socket.close();
        } catch {
            // Socket errors are logged at creation and close is best-effort.
        }
    }

    const entries = [...locations].slice(0, MAX_DEVICES);
    const devices: DlnaDevice[] = [];
    for (let index = 0; index < entries.length; index += MAX_CONCURRENT_DESCRIPTIONS) {
        const batch = await Promise.all(
            entries
                .slice(index, index + MAX_CONCURRENT_DESCRIPTIONS)
                .map(async ([location, sourceAddress]) => {
                    try {
                        const xml = await fetchDescription(location, sourceAddress);
                        return parseDeviceDescription(xml, location);
                    } catch (error) {
                        reportDiscoveryError('Could not inspect a discovered renderer', error);
                        return null;
                    }
                }),
        );
        for (const device of batch) {
            if (device) devices.push(device);
        }
    }
    return devices;
}

export function parseDeviceDescription(xml: string, location: string): DlnaDevice | null {
    const base = new URL(location);
    const udn = xml.match(/<UDN>([^<]+)<\/UDN>/i)?.[1]?.trim();
    const roomName = decodeXml(xml.match(/<roomName>([^<]+)<\/roomName>/i)?.[1]?.trim());
    const modelName = decodeXml(xml.match(/<modelName>([^<]+)<\/modelName>/i)?.[1]?.trim());
    const friendlyName = decodeXml(
        xml.match(/<friendlyName>([^<]+)<\/friendlyName>/i)?.[1]?.trim(),
    );
    const name =
        roomName && modelName
            ? `${roomName} (${modelName})`
            : roomName ||
              (friendlyName && !friendlyName.startsWith('RINCON_') ? friendlyName : null) ||
              modelName ||
              'Unknown DLNA Device';

    let controlUrl = '';
    let renderingControlUrl = '';
    for (const match of xml.matchAll(/<service>(.*?)<\/service>/gis)) {
        const block = match[1];
        const type = block.match(/<serviceType>([^<]+)<\/serviceType>/i)?.[1]?.trim();
        const value = block.match(/<controlURL>([^<]+)<\/controlURL>/i)?.[1]?.trim();
        if (!type || !value) continue;
        let serviceUrl: URL;
        try {
            serviceUrl = new URL(value, base);
        } catch {
            continue;
        }
        if (
            serviceUrl.protocol !== base.protocol ||
            serviceUrl.hostname !== base.hostname ||
            serviceUrl.username ||
            serviceUrl.password
        ) {
            continue;
        }
        if (type === AV_TRANSPORT_URN) controlUrl = serviceUrl.href;
        if (type === RENDERING_CONTROL_URN) renderingControlUrl = serviceUrl.href;
    }
    if (!controlUrl) return null;

    return {
        controlUrl,
        id: udn || randomUUID(),
        location,
        name: name.slice(0, 256),
        renderingControlUrl: renderingControlUrl || controlUrl,
    };
}

function createSocket(localAddress: string, locations: Map<string, string>) {
    return new Promise<dgram.Socket>((resolve) => {
        const socket = dgram.createSocket({ reuseAddr: true, type: 'udp4' });
        const message = Buffer.from(
            `M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDRESS}:${SSDP_PORT}\r\n` +
                `MAN: "ssdp:discover"\r\nMX: 3\r\nST: ${MEDIA_RENDERER_URN}\r\n\r\n`,
        );
        const send = () => {
            socket.send(message, SSDP_PORT, SSDP_ADDRESS, (error) => {
                if (error) reportDiscoveryError('SSDP search failed', error);
            });
        };
        socket.once('error', (error) => {
            reportDiscoveryError('SSDP socket failed', error);
            try {
                socket.close();
            } catch {
                // Ignore close errors after a socket error.
            }
            resolve(socket);
        });
        socket.on('message', (packet, remote) => {
            const location = packet
                .toString()
                .match(/^LOCATION:\s*(.+)$/im)?.[1]
                ?.trim();
            if (location && locations.size < MAX_DEVICES) {
                locations.set(location, remote.address);
            }
        });
        socket.bind(0, localAddress, () => {
            try {
                socket.setMulticastInterface(localAddress);
                socket.setMulticastTTL(4);
            } catch (error) {
                // Sending still works on interfaces that reject optional multicast settings.
                reportDiscoveryError('Could not configure SSDP multicast interface', error);
            }
            send();
            setTimeout(send, 500);
            setTimeout(send, 1500);
            resolve(socket);
        });
    });
}

function decodeXml(value: string | undefined): string | undefined {
    if (!value) return value;
    return value
        .replace(/&apos;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');
}

async function enrichDevicesWithTopology(devices: DlnaDevice[]): Promise<DlnaDevice[]> {
    const sonosDevices = devices.filter((device) => device.id.toUpperCase().includes('RINCON'));
    if (sonosDevices.length === 0) return devices;

    for (const delayMs of [1000, 2000, 4000, 6000]) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        const topologyStates = await Promise.all(
            sonosDevices.map((device) =>
                getZoneGroupState(device).catch((error: unknown) => {
                    reportDiscoveryError('Could not read Sonos group topology', error);
                    return '';
                }),
            ),
        );
        let bestResult: DlnaDevice[] | undefined;
        let bestScore = 0;
        let receivedTopology = false;

        for (const topology of topologyStates) {
            if (!topology) continue;
            receivedTopology = true;
            const consolidated = consolidateSonosTopology(devices, topology);
            const score = consolidated.filter(
                (device) => device.groupMembers || device.isPair,
            ).length;
            if (score > bestScore) {
                bestResult = consolidated;
                bestScore = score;
            }
        }
        if (bestResult) return bestResult;
        if (receivedTopology) return devices;
    }

    return devices;
}

function fetchDescription(location: string, sourceAddress: string): Promise<string> {
    return new Promise((resolve, reject) => {
        let url: URL;
        try {
            url = new URL(location);
        } catch {
            reject(new Error('Invalid renderer description URL'));
            return;
        }
        if (
            !['http:', 'https:'].includes(url.protocol) ||
            url.username ||
            url.password ||
            url.hostname !== sourceAddress
        ) {
            reject(new Error('Invalid renderer description URL'));
            return;
        }

        const client = url.protocol === 'https:' ? https : http;
        const request = client.get(url, { timeout: 3000 }, (response) => {
            if (response.statusCode !== 200) {
                response.destroy();
                reject(new Error('Renderer description request failed'));
                return;
            }
            const contentLength = Number(response.headers['content-length'] ?? 0);
            if (contentLength > MAX_DESCRIPTION_BYTES) {
                response.destroy();
                reject(new Error('Renderer description too large'));
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('data', (chunk: Buffer) => {
                size += chunk.byteLength;
                if (size > MAX_DESCRIPTION_BYTES) {
                    response.destroy(new Error('Renderer description too large'));
                    return;
                }
                chunks.push(chunk);
            });
            response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            response.on('error', reject);
        });
        request.on('timeout', () => request.destroy(new Error('Renderer description timed out')));
        request.on('error', reject);
    });
}

function getAttribute(attributes: string, name: string): string {
    return new RegExp(`\\b${name}=["']([^"']*)["']`, 'i').exec(attributes)?.[1] ?? '';
}

function getLocalIpv4Addresses(): string[] {
    const addresses = Object.values(os.networkInterfaces())
        .flatMap((interfaces) => interfaces ?? [])
        .filter((network) => network.family === 'IPv4' && !network.internal)
        .map((network) => network.address);
    return addresses.length > 0 ? addresses : ['0.0.0.0'];
}

function reportDiscoveryError(message: string, error: unknown): void {
    const detail = error instanceof Error ? ` (${error.name})` : '';
    process.stderr.write(`[DLNA] ${message}${detail}\n`);
}
