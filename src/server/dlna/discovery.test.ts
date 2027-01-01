import assert from 'node:assert/strict';
import test from 'node:test';

import { parseDeviceDescription } from './discovery.ts';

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
