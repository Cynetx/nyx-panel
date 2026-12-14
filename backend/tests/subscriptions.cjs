const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { SubscriptionService, hasRemainingAccess } = require('../dist/services/subscriptionService');
const { generateXrayJsonConfig } = require('../dist/xray/configGenerator');

const inbound = { id: randomUUID(), uuid: randomUUID(), remark: 'Example "A"', port: 12345,
  protocol: 'vless', network: 'ws', security: 'none', enabled: true, usedDataBytes: 0n, dataLimitGb: 0 };
const user = { id: randomUUID(), uuid: randomUUID(), username: 'sample', inboundIds: inbound.id };
const server = '127.0.0.1';

test('All export formats and the WebSocket listener enforce inbound assignments', () => {
  const other = { ...inbound, id: randomUUID(), uuid: randomUUID(), port: 10001 };
  const args = [user, [other], server, 'DEFAULT'];
  assert.equal(SubscriptionService.generateBase64Sub(...args), '');
  assert.deepEqual(SubscriptionService.generateSingBoxJson(...args).outbounds, []);
  assert.match(SubscriptionService.generateClashYaml(...args), /MATCH,REJECT/);
  const config = generateXrayJsonConfig([inbound, other], [user]);
  const clients = port => config.inbounds.find(i => i.port === port).settings.clients.map(c => c.id);
  assert.ok(clients(inbound.port).includes(user.uuid));
  assert.deepEqual(clients(10001), [other.uuid]);
  assert.equal(generateXrayJsonConfig([], []).inbounds.length, 1);
});

test('VMess links keep their protocol and transport for TCP, WS and gRPC', () => {
  for (const network of ['tcp', 'ws', 'grpc']) {
    const link = SubscriptionService.generateVlessLink(user, { ...inbound, protocol: 'vmess', network }, server, 'DEFAULT');
    assert.ok(link.startsWith('vmess://'));
    const profile = JSON.parse(Buffer.from(link.slice(8), 'base64'));
    assert.equal(profile.id, user.uuid);
    assert.equal(profile.net, network);
  }
});

test('Trojan exports carry the subscriber password, raw WebSocket stays cleartext', () => {
  const args = [user, [{ ...inbound, protocol: 'trojan', security: 'tls' }], server, 'DEFAULT'];
  const [proxy] = SubscriptionService.generateSingBoxJson(...args).outbounds;
  assert.equal(proxy.password, user.uuid);
  assert.equal(proxy.uuid, undefined);
  const yaml = SubscriptionService.generateClashYaml(...args);
  assert.equal(JSON.parse(yaml.match(/^proxies: (.*)$/m)[1])[0].password, user.uuid);
  assert.equal(SubscriptionService.generateSingBoxJson(user, [inbound], server, 'DEFAULT').outbounds[0].tls, undefined);
});

test('Quotas and dates are enforced even before the periodic expiry check', () => {
  const account = { expireDate: null, dataLimitGb: 0.5, usedDataBytes: 536870911n };
  assert.ok(hasRemainingAccess(account));
  assert.equal(hasRemainingAccess({ ...account, usedDataBytes: 536870912n }), false);
  assert.equal(hasRemainingAccess({ ...account, expireDate: new Date(0) }), false);
});
