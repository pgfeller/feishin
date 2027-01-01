import assert from 'node:assert/strict';
import test from 'node:test';

import { consolidateSonosTopology, parseDeviceDescription } from './discovery.ts';

const sonosDevice = (id: string, name: string) => ({
    controlUrl: `http://192.168.1.20:1400/${id}/control`,
    id: `uuid:${id}`,
    location: `http://192.168.1.20:1400/${id}/description.xml`,
    name,
    renderingControlUrl: `http://192.168.1.20:1400/${id}/rendering-control`,
});

const description = `
<root>
  <device>
    <UDN>uuid:renderer-1</UDN>
    <friendlyName>Living Room</friendlyName>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <controlURL>/av/control</controlURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
        <controlURL>http://127.0.0.1:8080/render/control</controlURL>
      </service>
    </serviceList>
  </device>
</root>`;

test('parses renderer services only when their control URLs stay on the device host', () => {
    const device = parseDeviceDescription(description, 'http://192.168.1.20:1400/device.xml');

    assert.equal(device?.name, 'Living Room');
    assert.equal(device?.controlUrl, 'http://192.168.1.20:1400/av/control');
    assert.equal(device?.renderingControlUrl, device?.controlUrl);
});

test('ignores malformed descriptions without an AVTransport control URL', () => {
    assert.equal(
        parseDeviceDescription(
            '<root><device><friendlyName>Other</friendlyName></device></root>',
            'http://192.168.1.20/device.xml',
        ),
        null,
    );
});

test('consolidates Sonos stereo pair members into the coordinator entry', () => {
    const devices = [
        sonosDevice('RINCON-COORDINATOR', 'Office (SYMFONISK Bookshelf)'),
        sonosDevice('RINCON-PAIR', 'Office (SYMFONISK Bookshelf)'),
        sonosDevice('RINCON-OTHER', 'Kitchen (Sonos Move)'),
    ];
    const topology = `
      <ZoneGroup Coordinator="RINCON-COORDINATOR" ChannelMapSet="RINCON-COORDINATOR:LF;RINCON-PAIR:RF">
        <ZoneGroupMember UUID="RINCON-COORDINATOR" ZoneName="Office" />
        <ZoneGroupMember UUID="RINCON-PAIR" ZoneName="Office" />
      </ZoneGroup>`;

    const result = consolidateSonosTopology(devices, topology);

    assert.equal(result.length, 2);
    assert.equal(result[0].id, 'uuid:RINCON-OTHER');
    assert.equal(result[1].id, 'uuid:RINCON-COORDINATOR');
    assert.equal(result[1].isPair, true);
    assert.equal(result[1].name, 'Office (Stereo Pair)');
});

test('matches upstream when a stereo group includes its Sub coordinator', () => {
    const devices = [
        sonosDevice('RINCON-SUB', 'Sub'),
        sonosDevice('RINCON-OFFICE-LEFT', 'Office (SYMFONISK Bookshelf)'),
        sonosDevice('RINCON-OFFICE-RIGHT', 'Office (SYMFONISK Bookshelf)'),
    ];
    const topology = `
      <ZoneGroup Coordinator="RINCON-SUB" ChannelMapSet="RINCON-OFFICE-LEFT:LF;RINCON-OFFICE-RIGHT:RF">
        <ZoneGroupMember UUID="RINCON-SUB" ZoneName="Sub" />
        <ZoneGroupMember UUID="RINCON-OFFICE-LEFT" ZoneName="Office" />
        <ZoneGroupMember UUID="RINCON-OFFICE-RIGHT" ZoneName="Office" />
      </ZoneGroup>`;

    const result = consolidateSonosTopology(devices, topology);

    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'uuid:RINCON-SUB');
    assert.equal(result[0].isPair, true);
    assert.equal(result[0].name, 'Sub (Stereo Pair)');
});

test('consolidates multi-room Sonos groups without classifying home-theater groups as pairs', () => {
    const devices = [
        sonosDevice('RINCON-COORDINATOR', 'Living Room'),
        sonosDevice('RINCON-SURROUND', 'Surround'),
    ];
    const topology = `
      <ZoneGroup Coordinator="RINCON-COORDINATOR" HTSatChanMapSet="RINCON-COORDINATOR:LF">
        <ZoneGroupMember UUID="RINCON-COORDINATOR" ZoneName="Living Room" />
        <ZoneGroupMember UUID="RINCON-SURROUND" ZoneName="Surround" />
      </ZoneGroup>`;

    const result = consolidateSonosTopology(devices, topology);

    assert.equal(result.length, 1);
    assert.equal(result[0].isPair, undefined);
    assert.equal(result[0].name, 'Group (2)');
    assert.deepEqual(
        result[0].groupMembers?.map((member) => member.id),
        ['uuid:RINCON-COORDINATOR', 'uuid:RINCON-SURROUND'],
    );
});

test('keeps discovery results flat when group topology references unknown devices', () => {
    const devices = [sonosDevice('RINCON-COORDINATOR', 'Office')];
    const topology = `
      <ZoneGroup Coordinator="RINCON-COORDINATOR" ChannelMapSet="pair">
        <ZoneGroupMember UUID="RINCON-COORDINATOR" ZoneName="Office" />
        <ZoneGroupMember UUID="RINCON-UNKNOWN" ZoneName="Office" />
      </ZoneGroup>`;

    assert.deepEqual(consolidateSonosTopology(devices, topology), devices);
});
