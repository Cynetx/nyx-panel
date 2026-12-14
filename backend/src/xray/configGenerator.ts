import { execFileSync } from 'child_process';
import { generateKeyPairSync, createPrivateKey, X509Certificate, createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

export interface InboundConfig {
  id: string;
  uuid?: string;
  remark: string;
  protocol: string;
  port: number;
  network: string;
  security: string;
  sni?: string;
  privateKey?: string;
  publicKey?: string;
  shortId?: string;
  enableFragment?: boolean;
  fragmentLength?: string;
  fragmentInterval?: string;
  customDomain?: string;
  fingerprint?: string;  // uTLS fingerprint (chrome, firefox, safari, ios, android, edge, random, randomized)
  certPath?: string;      // custom SSL Certificate file path
  keyPath?: string;       // custom SSL Private Key file path
  ssPassword?: string;   // Shadowsocks: shared inbound password
  ssCipher?: string;     // Shadowsocks: cipher method (default: chacha20-ietf-poly1305)
}

export interface UserConfig {
  id: string;
  username: string;
  uuid: string;
  email?: string;
  inboundIds?: string | null;
}

export function validateInboundCompatibility(inbound: { protocol?: string; network?: string; security?: string }): { valid: boolean; error?: string } {
  const proto = (inbound.protocol || 'vless').toLowerCase();
  const net = (inbound.network || 'tcp').toLowerCase();
  const sec = (inbound.security || 'reality').toLowerCase();

  if (!['tcp', 'ws', 'grpc', 'xhttp', 'splithttp'].includes(net) ||
      !['vless', 'vmess', 'trojan', 'shadowsocks'].includes(proto) ||
      !['tls', 'reality', 'none'].includes(sec)) return { valid: false, error: 'Unknown protocol, transport or security.' };
  if (proto === 'shadowsocks' && (net !== 'tcp' || sec !== 'none'))
    return { valid: false, error: 'Shadowsocks export requires TCP and native encryption.' };
  if (proto === 'vmess' && sec === 'reality')
    return { valid: false, error: 'VMess share links cannot represent REALITY.' };

  if (sec === 'reality') {
    if (net === 'ws' || net === 'websocket') {
      return {
        valid: false,
        error: 'پروتکل REALITY با نوع انتقال WebSocket سازگار نیست. برای REALITY از TCP، gRPC یا SplitHTTP استفاده کنید یا برای WebSocket امنیت TLS/None را انتخاب نمایید.'
      };
    }
  }

  if (proto === 'trojan' && sec === 'none') {
    return {
      valid: false,
      error: 'پروتکل Trojan نیازمند امنیت TLS یا REALITY است و بدون رمزنگاری قابل استفاده نیست.'
    };
  }

  return { valid: true };
}

export function generateX25519Keypair(xrayExecPath?: string): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  return {
    privateKey: privateKey.export({ format: 'jwk' }).d!,
    publicKey: publicKey.export({ format: 'jwk' }).x!
  };
}

// Self-signed certificate generator/provider for TLS inbounds to prevent Xray crash (missing certificates)
export function ensureTlsCertificate(domain: string = 'localhost'): { certPath: string; keyPath: string } {
  const binDir = path.join(process.cwd(), 'bin');
  if (!fs.existsSync(binDir)) {
    fs.mkdirSync(binDir, { recursive: true });
  }

  if (domain.length > 253 || !domain.split('.').every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)))
    throw new Error('Invalid TLS hostname.');
  const domainDir = path.join(process.env.DATA_DIR || binDir, 'certs', 'local-' + createHash('sha256').update(domain).digest('hex'));
  fs.mkdirSync(domainDir, { recursive: true, mode: 0o700 });
  const certPath = path.join(domainDir, 'fullchain.pem');
  const keyPath = path.join(domainDir, 'privkey.pem');

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    return { certPath, keyPath };
  }

  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', keyPath, '-out', certPath, '-days', '3650', '-subj', `/CN=${domain}`, '-addext', `subjectAltName=DNS:${domain}`
    ], { stdio: 'ignore' });
    return { certPath, keyPath };
  } catch {
    // The bundled Xray executable can generate a per-installation certificate without OpenSSL.
  }

  const xrayPath = path.join(binDir, process.platform === 'win32' ? 'xray.exe' : 'xray');
  const output = execFileSync(xrayPath, [
    'tls', 'cert', '-json', '-domain', domain, '-name', domain, '-expire', '87600h'
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const { certificate, key } = JSON.parse(output);
  let privateKey;
  try {
    privateKey = createPrivateKey(key.join('\n'));
  } catch {
    // Older Xray releases can label a PKCS#8 key as an RSA private key.
    privateKey = createPrivateKey({
      key: Buffer.from(key.slice(1, -1).join(''), 'base64'),
      format: 'der',
      type: 'pkcs8'
    });
  }
  fs.writeFileSync(keyPath, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  fs.writeFileSync(certPath, certificate.join('\n'));
  return { certPath, keyPath };
}

export interface WarpConfigOptions {
  enabled: boolean;
  mode?: 'ALL' | 'SANCTIONED';
  secretKey?: string;
  address?: string[];
  publicKey?: string;
  endpoint?: string;
}

export function generateXrayJsonConfig(
  inbounds: InboundConfig[],
  users: UserConfig[],
  warpOptions?: WarpConfigOptions
) {
  const xrayInbounds: any[] = [
    {
      listen: "127.0.0.1",
      port: 10085,
      protocol: "dokodemo-door",
      settings: {
        address: "127.0.0.1"
      },
      tag: "api"
    }
  ];

  for (const inbound of inbounds) {
    const isReality = inbound.security === 'reality';
    const proto = (inbound.protocol || 'vless').toLowerCase();
    const net = (inbound.network || 'tcp').toLowerCase();
    const clientList: any[] = [];
    const addedUuids = new Set<string>();
    // Track emails too — Xray requires globally-unique emails within each inbound
    const addedEmails = new Set<string>();

    // 1. Always add Inbound's own UUID as a client.
    //    Use a "~" prefix on the email so it can never clash with a real username.
    const inboundUuid = inbound.uuid || inbound.id;
    if (inboundUuid) {
      const inboundEmail = `~${inbound.remark}`; // namespace-safe email for inbound's own client
      if (proto === 'trojan') {
        clientList.push({ password: inboundUuid, email: inboundEmail });
      } else if (proto === 'vmess') {
        clientList.push({ id: inboundUuid, alterId: 0, email: inboundEmail });
      } else {
        // VLESS
        clientList.push({
          id: inboundUuid,
          ...(isReality && net === 'tcp' ? { flow: 'xtls-rprx-vision' } : {}),
          email: inboundEmail
        });
      }
      addedUuids.add(inboundUuid);
      addedEmails.add(inboundEmail);
    }

    // 2. Add active user UUIDs assigned to this inbound
    for (const u of users) {
      if (u.uuid && !addedUuids.has(u.uuid)) {
        // If user is restricted to specific inbounds, check access
        if (u.inboundIds && u.inboundIds.trim()) {
          const allowed = u.inboundIds.split(',').map(s => s.trim());
          if (!allowed.includes(inbound.id) && !allowed.includes(inbound.uuid || '')) {
            continue;
          }
        }

        // Skip users whose email/username would collide with an already-added entry
        if (addedEmails.has(u.username)) continue;

        if (proto === 'trojan') {
          clientList.push({ password: u.uuid, email: u.username });
        } else if (proto === 'vmess') {
          clientList.push({ id: u.uuid, alterId: 0, email: u.username });
        } else {
          // VLESS
          clientList.push({
            id: u.uuid,
            ...(isReality && net === 'tcp' ? { flow: 'xtls-rprx-vision' } : {}),
            email: u.username
          });
        }
        addedUuids.add(u.uuid);
        addedEmails.add(u.username);
      }
    }

    // Settings per protocol
    let protocolSettings: any = {};
    if (proto === 'shadowsocks') {
      // Shadowsocks: single shared password for all users of this inbound
      // Xray uses a single server-side password; clients connect with that password.
      const cipher = inbound.ssCipher || 'chacha20-ietf-poly1305';
      const password = inbound.ssPassword || inbound.uuid || inbound.id || 'nyx-ss-default';
      protocolSettings = {
        method: cipher,
        password,
        network: 'tcp,udp'
      };
    } else if (proto === 'trojan') {
      protocolSettings = {
        clients: clientList
      };
    } else if (proto === 'vmess') {
      protocolSettings = {
        clients: clientList
      };
    } else {
      // VLESS
      protocolSettings = {
        clients: clientList,
        decryption: 'none'
      };
    }

    // Stream Settings:
    // - WS + REALITY     → override to 'none' (REALITY is incompatible with standard WebSocket)
    // - WS + TLS/None    → valid
    // - XHTTP (SplitHTTP) → supports REALITY, TLS, and None
    // - gRPC / TCP       → supports REALITY, TLS, and None
    let effectiveSecurity = inbound.security || 'reality';
    if (net === 'ws' || net === 'websocket') {
      if (effectiveSecurity === 'reality') {
        // REALITY is not supported on standard WS — downgrade to none
        effectiveSecurity = 'none';
        console.warn(`[Nyx Config] ⚠️ Inbound '${inbound.remark}': REALITY+WS is incompatible — security overridden to none.`);
      }
    }

    const streamSettings: any = {
      network: net === 'xhttp' ? 'splithttp' : net,
      security: effectiveSecurity
    };

    if (effectiveSecurity === 'reality') {
      if (!inbound.privateKey) {
        console.warn(`[Nyx Config] ⚠️ Inbound ${inbound.remark} has no privateKey!`);
      }
      const targetSni = inbound.sni || 'yahoo.com';
      streamSettings.realitySettings = {
        show: false,
        dest: `${targetSni}:443`,
        xver: 0,
        serverNames: [targetSni],
        privateKey: inbound.privateKey || '',
        minClientVer: '',
        maxClientVer: '',
        maxTimeDiff: 0,
        shortIds: [inbound.shortId || '6ba7b810']
      };
    } else if (effectiveSecurity === 'tls') {
      let resolvedCertPath = inbound.certPath;
      let resolvedKeyPath = inbound.keyPath;

      if (!resolvedCertPath && !resolvedKeyPath) {
        const certFiles = ensureTlsCertificate(inbound.sni || inbound.customDomain || 'localhost');
        resolvedCertPath = certFiles.certPath;
        resolvedKeyPath = certFiles.keyPath;
      }

      if (!resolvedCertPath || !resolvedKeyPath) throw new Error('Both TLS certificate and key paths are required.');
      const cert = new X509Certificate(fs.readFileSync(resolvedCertPath));
      if (!cert.checkPrivateKey(createPrivateKey(fs.readFileSync(resolvedKeyPath))) ||
          !cert.checkHost(inbound.sni || inbound.customDomain || 'localhost') ||
          Date.parse(cert.validTo) <= Date.now() || Date.parse(cert.validFrom) > Date.now())
        throw new Error('TLS certificate validity, key or hostname mismatch for ' + inbound.remark);

      streamSettings.tlsSettings = {
        serverName: inbound.sni || '',
        alpn: ['http/1.1', 'h2'],
        certificates: [
          {
            certificateFile: resolvedCertPath,
            keyFile: resolvedKeyPath
          }
        ]
      };
    }

    streamSettings.sockopt = {
      tcpKeepAliveIdle: 100
    };

    if (net === 'ws') {
      streamSettings.wsSettings = {
        path: '/nyx'
      };
    } else if (net === 'xhttp' || net === 'splithttp') {
      streamSettings.splithttpSettings = {
        path: '/nyx-xhttp',
        mode: 'auto'
      };
    } else if (net === 'grpc') {
      streamSettings.grpcSettings = {
        serviceName: 'nyx-grpc',
        multiMode: false
      };
    }

    xrayInbounds.push({
      listen: inbound.port === 10001 ? "127.0.0.1" : "0.0.0.0",
      tag: `inbound-${inbound.id}`,
      port: inbound.port,
      protocol: proto,
      settings: protocolSettings,
      streamSettings,
      sniffing: {
        enabled: true,
        destOverride: ['http', 'tls', 'quic'],
        routeOnly: true // CRITICAL: prevents destination IP mangling on real-time UDP voice/video/WebRTC packets (Clubhouse, Telegram, WhatsApp)
      }
    });
  }

  const outbounds: any[] = [
    {
      protocol: "freedom",
      tag: "direct",
      settings: {
        domainStrategy: "UseIP",
        userLevel: 0
      }
    },
    {
      protocol: "blackhole",
      tag: "blocked"
    },
    {
      protocol: "freedom",
      tag: "api"
    }
  ];

  const routingRules: any[] = [
    {
      type: "field",
      inboundTag: ["api"],
      outboundTag: "api"
    },
    {
      type: "field",
      protocol: ["bittorrent"],
      outboundTag: "blocked"
    }
  ];

  // If Cloudflare WARP Outbound is enabled, inject WireGuard outbound protocol & routing rules
  // CRITICAL SAFETY CHECK: Only inject WARP if registration was successful (keys must be non-empty and valid base64).
  // If registration failed/timed-out, warpOptions.secretKey will be empty → skip silently to prevent Xray crash loops.
  const isWarpKeyValid = (key?: string): boolean => {
    if (!key || key.trim().length < 32) return false;
    try { Buffer.from(key.trim(), 'base64'); return true; } catch { return false; }
  };

  if (warpOptions && warpOptions.enabled && isWarpKeyValid(warpOptions.secretKey) && isWarpKeyValid(warpOptions.publicKey)) {
    const warpOutbound = {
      protocol: "wireguard",
      settings: {
        secretKey: warpOptions.secretKey!.trim(),
        address: (warpOptions.address || []).filter(Boolean).length > 0
          ? warpOptions.address
          : ["172.16.0.2/32", "2606:4700:110:8f43:86d7:e76a:be77:8a1/128"],
        mtu: 1280, // Required for Cloudflare WARP — missing this causes WireGuard handshake failure
        peers: [
          {
            publicKey: warpOptions.publicKey!.trim(),
            endpoint: warpOptions.endpoint || "engage.cloudflareclient.com:2408",
            allowedIPs: ["0.0.0.0/0", "::/0"]
          }
        ]
      },
      tag: "warp"
    };

    if (warpOptions.mode === 'ALL') {
      // Place WARP as the primary default outbound
      outbounds.unshift(warpOutbound);
      console.log('[Nyx Config] 🌐 Cloudflare WARP activated as PRIMARY outbound (100% traffic routed through WARP)');
    } else {
      // Add WARP outbound & routing rules for sanctioned services (ChatGPT, Netflix, Spotify)
      outbounds.push(warpOutbound);
      routingRules.push({
        type: "field",
        domain: [
          "domain:openai.com",
          "domain:chatgpt.com",
          "domain:ai.com",
          "domain:netflix.com",
          "domain:spotify.com",
          "domain:ipinfo.io",
          "domain:cloudflare.com",
          "geosite:openai",
          "geosite:netflix",
          "geosite:spotify"
        ],
        outboundTag: "warp"
      });
      console.log('[Nyx Config] 🌐 Cloudflare WARP activated for SANCTIONED & STREAMING services (OpenAI, ChatGPT, Netflix, Spotify)');
    }
  } else if (warpOptions && warpOptions.enabled) {
    // WARP is marked enabled but keys are missing/invalid (registration failed)
    console.warn('[Nyx Config] ⚠️ WARP is enabled but registration keys are missing or invalid. Skipping WARP outbound to prevent Xray crash. Please re-register WARP from the panel.');
  }

  const fullConfig = {
    log: {
      loglevel: "warning"
    },
    stats: {},
    api: {
      tag: "api",
      services: ["HandlerService", "StatsService", "LoggerService"]
    },
    policy: {
      levels: {
        "0": {
          handshake: 4,
          connIdle: 300,
          uplinkOnly: 2,
          downlinkOnly: 5,
          statsUserUplink: true,
          statsUserDownlink: true,
          bufferSize: 10240
        }
      },
      system: {
        statsInboundUplink: true,
        statsInboundDownlink: true,
        statsOutboundUplink: true,
        statsOutboundDownlink: true
      }
    },
    inbounds: xrayInbounds,
    outbounds,
    routing: {
      domainStrategy: "IPIfNonMatch",
      rules: routingRules
    }
  };

  return fullConfig;
}

export function saveXrayConfig(config: any): string {
  const binDir = path.join(process.cwd(), 'bin');
  if (!fs.existsSync(binDir)) {
    fs.mkdirSync(binDir, { recursive: true });
  }
  const configPath = path.join(binDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
  return configPath;
}
