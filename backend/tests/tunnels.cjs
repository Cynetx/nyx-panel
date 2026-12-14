const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TunnelManager } = require('../dist/services/tunnelManager');

const params = {
  iranIp: '192.0.2.10',
  kharejIp: '192.0.2.20',
  tunnelPort: 8443,
  targetInboundPort: 443,
  secret: 'sample-only',
  lang: 'en'
};

test('Rathole exposes a relay port and connects to it from the Xray host', () => {
  const request = { ...params, tunnelType: 'RATHOLE' };
  assert.match(TunnelManager.generateIranScript(request), /\[server\.services\.nyx_v2ray\][\s\S]+bind_addr = "0\.0\.0\.0:443"/);
  assert.match(TunnelManager.generateKharejScript(request), /remote_addr = "192\.0\.2\.10:8443"[\s\S]+local_addr = "127\.0\.0\.1:443"/);
  assert.throws(() => TunnelManager.generateIranScript({ ...request, tunnelPort: 443 }), /distinct ports/);
});

test('GOST relay restricts the server destination and requires authentication', () => {
  const request = { ...params, tunnelType: 'GOST' };
  assert.match(TunnelManager.generateKharejScript(request), /relay\+mws:\/\/nyx:sample-only@:8443\/127\.0\.0\.1:443/);
  assert.match(TunnelManager.generateIranScript(request), /relay\+mws:\/\/nyx:sample-only@192\.0\.2\.20:8443\?nodelay=false/);
});

test('DNSTT requires the designated domain and passes the public key to the client', () => {
  const request = { ...params, tunnelType: 'WHITE_DNS_TUNNEL' };
  assert.throws(() => TunnelManager.generateIranScript(request), /domain you control/);
  assert.match(TunnelManager.generateIranScript({ ...request, whiteDomain: 'relay.example.test' }),
    /-pubkey-file \/opt\/dnstt\/key\.pub relay\.example\.test 0\.0\.0\.0:443/);
});
