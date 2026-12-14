import { Inbound, User } from '@prisma/client';
import { isIP } from 'net';

type Subscriber = Pick<User, 'uuid' | 'inboundIds'> | Inbound;

export function hasRemainingAccess(account: { expireDate: Date | null; dataLimitGb: number; usedDataBytes: bigint }): boolean {
  return (!account.expireDate || account.expireDate.getTime() > Date.now()) &&
    (!account.dataLimitGb || account.usedDataBytes < BigInt(Math.round(account.dataLimitGb * 2 ** 30)));
}

export function subscriptionInbounds(subscriber: Subscriber, inbounds: Inbound[]): Inbound[] {
  const user = 'inboundIds' in subscriber ? subscriber : null;
  const allowed = user?.inboundIds ? new Set(user.inboundIds.split(',').map(s => s.trim())) : null;
  return inbounds.filter(i => i.enabled && hasRemainingAccess(i) &&
    (!user || i.protocol !== 'shadowsocks') && (!allowed || allowed.has(i.id) || allowed.has(i.uuid)));
}

function endpoint(i: Inbound, server: string) {
  const host = i.customDomain?.trim() || server;
  const bridge = i.port === 10001 && i.network === 'ws';
  const port = bridge ? 443 : i.port;
  const security = bridge ? 'tls' : i.security;
  const sni = bridge ? host : i.sni || host;
  const network = i.network === 'splithttp' ? 'xhttp' : i.network;
  return { host, port, security, sni, network };
}

export class SubscriptionService {
  static generateVlessLink(inbound: Inbound, server: string, isp?: string): string;
  static generateVlessLink(user: Subscriber, inbound: Inbound, server: string, isp: string): string;
  static generateVlessLink(first: Subscriber, second: Inbound | string, third = 'DEFAULT', fourth = 'DEFAULT'): string {
    const i = typeof second === 'string' ? first as Inbound : second;
    const { host, port, security, sni, network } = endpoint(i, typeof second === 'string' ? second : third);
    const address = isIP(host) === 6 ? '[' + host + ']' : host;
    const label = 'Nyx-' + i.remark + '-' + (typeof second === 'string' ? third : fourth);
    const id = first.uuid;
    const fp = i.fingerprint || 'chrome';
    if (i.protocol === 'shadowsocks') {
      const credentials = Buffer.from((i.ssCipher || 'chacha20-ietf-poly1305') + ':' + (i.ssPassword || i.uuid)).toString('base64url');
      return `ss://${credentials}@${address}:${port}#${encodeURIComponent(label)}`;
    }
    if (i.protocol === 'vmess') {
      const profile = { v: '2', ps: label, add: host, port: String(port), id, aid: '0', scy: 'auto', net: network,
        type: network === 'grpc' ? 'gun' : 'none', host: sni,
        path: ({ ws: '/nyx', grpc: 'nyx-grpc', xhttp: '/nyx-xhttp' } as Record<string,string>)[network] || '',
        tls: security === 'tls' ? 'tls' : '', sni, fp };
      return 'vmess://' + Buffer.from(JSON.stringify(profile)).toString('base64');
    }
    const q = new URLSearchParams({ type: network, security });
    if (i.protocol === 'vless') q.set('encryption', 'none');
    if (security !== 'none') {
      q.set('sni', sni);
      q.set('fp', fp);
    }
    if (security === 'reality') {
      q.set('pbk', i.publicKey || '');
      q.set('sid', i.shortId || '6ba7b810');
      if (network === 'tcp' && i.protocol === 'vless') q.set('flow', 'xtls-rprx-vision');
    }
    if (network === 'grpc') q.set('serviceName', 'nyx-grpc');
    if (network === 'ws' || network === 'xhttp') {
      q.set('path', network === 'ws' ? '/nyx' : '/nyx-xhttp');
      q.set('host', sni);
      if (network === 'xhttp') q.set('mode', 'auto');
    }
    if (i.enableFragment && i.port !== 10001 && security !== 'none')
      q.set('fragment', [i.fragmentLength || '100-200', i.fragmentInterval || '10-20', 'tlshello'].join(','));
    return `${i.protocol}://${id}@${address}:${port}?${q}#${encodeURIComponent(label)}`;
  }

  static generateBase64Sub(user: Subscriber, inbounds: Inbound[], server: string, isp: string) {
    const links = subscriptionInbounds(user, inbounds).map(i => this.generateVlessLink(user, i, server, isp));
    return Buffer.from(links.join('\n')).toString('base64');
  }

  static generateSingBoxJson(user: Subscriber, inbounds: Inbound[], server: string, isp: string) {
    const outbounds = subscriptionInbounds(user, inbounds).filter(supportsNative).map(i => {
      const { host, port, security, sni, network } = endpoint(i, server);
      const base = { type: i.protocol, tag: 'Nyx-' + i.remark + '-' + i.port, server: host, server_port: port };
      if (i.protocol === 'shadowsocks') return { ...base, method: i.ssCipher, password: i.ssPassword || i.uuid };
      return { ...base, ...(i.protocol === 'trojan' ? { password: user.uuid } : { uuid: user.uuid }),
        ...(i.protocol === 'vmess' ? { security: 'auto' } : {}),
        ...(i.protocol === 'vless' && network === 'tcp' && security === 'reality' ? { flow: 'xtls-rprx-vision' } : {}),
        ...(security === 'none' ? {} : { tls: { enabled: true, server_name: sni,
          utls: { enabled: true, fingerprint: i.fingerprint || 'chrome' },
          ...(security === 'reality' ? { reality: { enabled: true, public_key: i.publicKey, short_id: i.shortId || '6ba7b810' } } : {}) } }),
        ...(network === 'ws' ? { transport: { type: 'ws', path: '/nyx', headers: { Host: sni } } } : {}),
        ...(network === 'grpc' ? { transport: { type: 'grpc', service_name: 'nyx-grpc' } } : {}) };
    });
    return { log: { level: 'info' }, inbounds: [{ type: 'mixed', listen: '127.0.0.1', listen_port: 2080 }],
      outbounds, route: { auto_detect_interface: true, final: outbounds[0]?.tag } };
  }

  static generateClashYaml(user: Subscriber, inbounds: Inbound[], server: string, isp: string) {
    const proxies = subscriptionInbounds(user, inbounds).filter(supportsNative).map(i => {
      const { host, port, security, sni, network } = endpoint(i, server);
      const base = { name: 'Nyx-' + i.remark + '-' + i.port, server: host, port, udp: true };
      if (i.protocol === 'shadowsocks') return { ...base, type: 'ss', cipher: i.ssCipher, password: i.ssPassword || i.uuid };
      return { ...base, type: i.protocol, network,
        ...(i.protocol === 'trojan' ? { password: user.uuid, sni } : { uuid: user.uuid, servername: sni }),
        ...(i.protocol === 'vmess' ? { alterId: 0, cipher: 'auto' } : {}),
        tls: security !== 'none', 'client-fingerprint': i.fingerprint || 'chrome',
        ...(security === 'reality' ? { 'reality-opts': { 'public-key': i.publicKey, 'short-id': i.shortId || '6ba7b810' } } : {}),
        ...(security === 'reality' && network === 'tcp' && i.protocol === 'vless' ? { flow: 'xtls-rprx-vision' } : {}),
        ...(network === 'ws' ? { 'ws-opts': { path: '/nyx', headers: { Host: sni } } } : {}),
        ...(network === 'grpc' ? { 'grpc-opts': { 'grpc-service-name': 'nyx-grpc' } } : {}) };
    });
    const names = proxies.map(p => p.name);
    // JSON flow collections are valid YAML and safely quote user-supplied remarks and hostnames.
    return ['mixed-port: 7890', 'allow-lan: false', 'mode: rule',
      'proxies: ' + JSON.stringify(proxies),
      'proxy-groups: ' + JSON.stringify(names.length ? [{ name: 'Nyx', type: 'url-test', proxies: names,
        url: 'https://www.gstatic.com/generate_204', interval: 300 }] : []),
      'rules: ' + JSON.stringify([names.length ? 'MATCH,Nyx' : 'MATCH,REJECT']), ''].join('\n');
  }
}

export function supportsNative(i: Inbound) {
  return ['ws', 'tcp', 'grpc'].includes(i.network);
}
