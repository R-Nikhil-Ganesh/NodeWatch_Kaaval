// Unit tests for LAN address detection (no backend needed):  npm run test:network
// Guards the "I moved to a different Wi-Fi" case: phones must be handed the PC's CURRENT address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickLanIp } from '../../src/services/lanAddress.js';
import { resolvePublicEndpoint } from '../../src/services/storageService.js';
import { config } from '../../src/config/index.js';

const v4 = (address, internal = false) => ({ family: 'IPv4', address, internal });

test('picks the Wi-Fi address and ignores the WSL/Docker virtual adapters (this PC)', () => {
  assert.equal(pickLanIp({
    'Wi-Fi': [v4('192.168.29.210')],
    'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)],
    'vEthernet (WSL (Hyper-V firewall))': [v4('172.17.176.1')],
  }), '192.168.29.210');
});

test('follows the network when it changes: a new Wi-Fi gives a new address', () => {
  const home = { 'Wi-Fi': [v4('192.168.29.210')] };
  const office = { 'Wi-Fi': [v4('10.20.4.77')] };
  const hotspot = { 'Wi-Fi': [v4('172.20.10.3')] };
  assert.equal(pickLanIp(home), '192.168.29.210');
  assert.equal(pickLanIp(office), '10.20.4.77');
  assert.equal(pickLanIp(hotspot), '172.20.10.3');
});

test('prefers Wi-Fi over a plain Ethernet adapter, but uses Ethernet when it is all there is', () => {
  assert.equal(pickLanIp({ Ethernet: [v4('192.168.1.5')], 'Wi-Fi': [v4('192.168.29.210')] }), '192.168.29.210');
  assert.equal(pickLanIp({ Ethernet: [v4('192.168.1.5')] }), '192.168.1.5');
});

test('Linux/macOS style names work too', () => {
  assert.equal(pickLanIp({ lo: [v4('127.0.0.1', true)], docker0: [v4('172.17.0.1')], wlan0: [v4('192.168.0.12')] }), '192.168.0.12');
  assert.equal(pickLanIp({ en0: [v4('192.168.0.40')], utun3: [v4('10.8.0.2')] }), '192.168.0.40');
});

test('ignores link-local, public and IPv6 addresses', () => {
  assert.equal(pickLanIp({ 'Wi-Fi': [v4('169.254.10.5')] }), null); // no DHCP lease yet
  assert.equal(pickLanIp({ 'Wi-Fi': [v4('8.8.8.8')] }), null);
  assert.equal(pickLanIp({ 'Wi-Fi': [{ family: 'IPv6', address: 'fe80::1', internal: false }] }), null);
});

test('offline / nothing usable gives null instead of throwing', () => {
  assert.equal(pickLanIp({}), null);
  assert.equal(pickLanIp({ 'Loopback Pseudo-Interface 1': [v4('127.0.0.1', true)] }), null);
  assert.equal(pickLanIp(null), null);
});

test('172.x is only a LAN address inside 172.16-31', () => {
  assert.equal(pickLanIp({ 'Wi-Fi': [v4('172.32.0.5')] }), null);
  assert.equal(pickLanIp({ 'Wi-Fi': [v4('172.16.0.5')] }), '172.16.0.5');
});

test('storage endpoint for phones is built from the detected address and LAN port', { skip: !!config.storage.publicEndpoint || !!config.storage.publicHost }, () => {
  assert.equal(
    resolvePublicEndpoint({ 'Wi-Fi': [v4('192.168.29.210')] }),
    `http://192.168.29.210:${config.storage.lanPort}`
  );
  assert.equal(
    resolvePublicEndpoint({ 'Wi-Fi': [v4('10.20.4.77')] }),
    `http://10.20.4.77:${config.storage.lanPort}`
  );
  assert.equal(resolvePublicEndpoint({}), ''); // offline: caller falls back to the normal link
});

test('an explicit MINIO_PUBLIC_ENDPOINT / MINIO_PUBLIC_HOST still wins over detection', () => {
  const saved = { ...config.storage };
  try {
    config.storage.publicEndpoint = 'http://example.test:9000';
    assert.equal(resolvePublicEndpoint({ 'Wi-Fi': [v4('192.168.1.2')] }), 'http://example.test:9000');
    config.storage.publicEndpoint = '';
    config.storage.publicHost = '10.1.1.1';
    assert.equal(resolvePublicEndpoint({ 'Wi-Fi': [v4('192.168.1.2')] }), `http://10.1.1.1:${config.storage.lanPort}`);
  } finally {
    Object.assign(config.storage, saved);
  }
});
