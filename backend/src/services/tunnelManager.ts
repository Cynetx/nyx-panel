import { isIP } from 'net';

export interface TunnelParams {
  iranIp: string;
  kharejIp: string;
  tunnelPort: number;
  targetInboundPort: number;
  secret: string;
  tunnelType: 'GOST' | 'RATHOLE' | 'ICMP_TUNNEL' | 'WHITE_DNS_TUNNEL' | 'IPV6_RELAY';
  whiteDnsServer?: string;
  whiteDomain?: string;
  lang?: 'en' | 'fa';
}

function validateParams(params: TunnelParams) {
  const host = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;
  for (const value of [params.iranIp, params.kharejIp, params.whiteDnsServer, params.whiteDomain]) {
    if (value && (typeof value !== 'string' || (!isIP(value) && !host.test(value)))) throw new Error('Invalid tunnel host.');
  }
  if (!['GOST', 'RATHOLE', 'ICMP_TUNNEL', 'WHITE_DNS_TUNNEL', 'IPV6_RELAY'].includes(params.tunnelType))
    throw new Error('Unknown tunnel type.');
  if (params.tunnelType === 'RATHOLE' &&
      (params.tunnelPort === params.targetInboundPort || !params.iranIp || params.iranIp === 'IRAN_SERVER_IP'))
    throw new Error('Rathole requires a relay address and two distinct ports.');
  if (params.tunnelType === 'WHITE_DNS_TUNNEL' &&
      (!params.whiteDomain || !params.whiteDomain.includes('.') || !host.test(params.whiteDomain) || isIP(params.whiteDomain)))
    throw new Error('Enter the DNS tunnel domain you control.');
  if (params.tunnelType === 'IPV6_RELAY' && isIP(params.kharejIp) !== 4)
    throw new Error('IPv4 forwarding requires an IPv4 destination.');
  if (params.tunnelType === 'ICMP_TUNNEL' && !/^\d{1,9}$/.test(params.secret))
    throw new Error('PingTunnel expects a numeric key of at most nine digits.');
  if (![params.targetInboundPort, params.tunnelPort].every(p => Number.isInteger(p) && p > 0 && p < 65536) ||
      !/^[a-zA-Z0-9_+-]{1,128}$/.test(params.secret)) throw new Error('Invalid tunnel port or secret.');
}

function authority(host: string) {
  return isIP(host) === 6 ? '[' + host + ']' : host;
}

const gostInstall = `[ "$(uname -m)" = x86_64 ] || { echo "Install GOST v3 for this architecture first." >&2; exit 1; }
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl -fsSL https://github.com/go-gost/gost/releases/download/v3.0.0/gost_3.0.0_linux_amd64.tar.gz -o "$archive"
printf '%s  %s\\n' 7b74e679872d1431da152d5df4b3192f660af54c0930bb8de296d10d5603863d "$archive" | sha256sum -c -
tar -xzf "$archive" -O gost > /usr/local/bin/gost.new
chmod 755 /usr/local/bin/gost.new
mv /usr/local/bin/gost.new /usr/local/bin/gost`;

const ratholeInstall = `[ "$(uname -m)" = x86_64 ] || { echo "Install Rathole v0.5 for this architecture first." >&2; exit 1; }
install -d -m 700 /opt/rathole
cd /opt/rathole
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl -fsSL https://github.com/rathole-org/rathole/releases/download/v0.5.0/rathole-x86_64-unknown-linux-gnu.zip -o "$archive"
printf '%s  %s\\n' 3e7d0d0f365120cd3cd351d147d1a12ee960c8068b464d4dd533a3821873b80e "$archive" | sha256sum -c -
unzip -p "$archive" rathole > rathole.new
chmod 755 rathole.new
mv rathole.new rathole`;

const dnsttVersion = 'v1.20260501.0';

export class TunnelManager {
  /**
   * Generates a 1-click Linux command script for setting up an Iran Relay Node with auto-restart service
   */
  static generateIranScript(params: TunnelParams): string {
    validateParams(params);
    const { kharejIp, tunnelPort, targetInboundPort, secret, tunnelType, whiteDnsServer, whiteDomain } = params;

    if (tunnelType === 'GOST') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — Iran Relay Node Auto-Setup (Gost v3)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Downloading & Installing Gost v3..."
${gostInstall}

echo "⚙️  [2/3] Configuring Nyx Gost Relay Service..."
cat <<EOF > /etc/systemd/system/nyx-gost-relay.service
[Unit]
Description=Nyx Gost Relay Client Service
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/gost -L=tcp://:${targetInboundPort}/127.0.0.1:${targetInboundPort} -F=relay+mws://nyx:${secret}@${authority(kharejIp)}:${tunnelPort}?nodelay=false
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting & Enabling Systemd Service..."
systemctl daemon-reload
systemctl enable nyx-gost-relay.service
systemctl restart nyx-gost-relay.service

echo "===================================================="
echo "✅ Nyx Gost Relay Tunnel is ONLINE on Port ${targetInboundPort}!"
echo "📡 Traffic forwarded to Kharej (${kharejIp}:${tunnelPort})"
echo "📋 Status check: systemctl status nyx-gost-relay.service"
echo "===================================================="
`;
    }

    if (tunnelType === 'RATHOLE') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — Public relay (Rathole Server)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing Rathole on the public relay..."
${ratholeInstall}

echo "⚙️  [2/3] Creating Rathole Server Configuration..."
cat <<EOF > /opt/rathole/server.toml
[server]
bind_addr = "0.0.0.0:${tunnelPort}"
default_token = "${secret}"

[server.services.nyx_v2ray]
type = "tcp"
bind_addr = "0.0.0.0:${targetInboundPort}"
EOF

cat <<EOF > /etc/systemd/system/nyx-rathole-server.service
[Unit]
Description=Nyx Rathole Server Tunnel
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/rathole
ExecStart=/opt/rathole/rathole /opt/rathole/server.toml
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting Systemd Service..."
systemctl daemon-reload
systemctl enable nyx-rathole-server.service
systemctl restart nyx-rathole-server.service

echo "===================================================="
echo "✅ Nyx Rathole Server Listener is ONLINE on Port ${tunnelPort}!"
echo "===================================================="
`;
    }

    if (tunnelType === 'ICMP_TUNNEL') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — ICMP Ping Tunnel Client (Iran Node)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing PingTunnel on Iran Server..."
mkdir -p /opt/pingtunnel && cd /opt/pingtunnel
apt-get update -qq && apt-get install -y -qq wget unzip
wget -q https://github.com/esrrhs/pingtunnel/releases/latest/download/pingtunnel_linux_amd64.zip
unzip -o -q pingtunnel_linux_amd64.zip && chmod +x pingtunnel

echo "⚙️  [2/3] Creating PingTunnel Systemd Service..."
cat <<EOF > /etc/systemd/system/nyx-pingtunnel-client.service
[Unit]
Description=Nyx ICMP PingTunnel Client
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/pingtunnel
ExecStart=/opt/pingtunnel/pingtunnel -type client -l :${targetInboundPort} -s ${kharejIp} -t 127.0.0.1:${targetInboundPort} -key ${secret}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting PingTunnel Client..."
systemctl daemon-reload
systemctl enable nyx-pingtunnel-client.service
systemctl restart nyx-pingtunnel-client.service

echo "===================================================="
echo "✅ ICMP Ping Tunnel Client active on Port ${targetInboundPort}!"
echo "Check connectivity from a client through the relay."
echo "===================================================="
`;
    }

    if (tunnelType === 'WHITE_DNS_TUNNEL') {
      const dnsResolver = authority(whiteDnsServer || 'dns.google');
      const domain = whiteDomain;
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — White DNS Tunnel Client (Port 53)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing dnstt client..."
install -d -m 700 /opt/dnstt
test -s /opt/dnstt/key.pub || { echo "Copy the DNS server's public key to /opt/dnstt/key.pub." >&2; exit 1; }
command -v go >/dev/null || { echo "Install Go 1.21 or newer." >&2; exit 1; }
GOBIN=/opt/dnstt go install www.bamsoftware.com/git/dnstt.git/dnstt-client@${dnsttVersion}

echo "⚙️  [2/3] Configuring DNS Tunnel Service..."
cat <<EOF > /etc/systemd/system/nyx-dnstt-client.service
[Unit]
Description=Nyx dnstt Client Tunnel
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/dnstt
ExecStart=/opt/dnstt/dnstt-client -doh https://${dnsResolver}/dns-query -pubkey-file /opt/dnstt/key.pub ${domain} 0.0.0.0:${targetInboundPort}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting dnstt client..."
systemctl daemon-reload
systemctl enable nyx-dnstt-client.service
systemctl restart nyx-dnstt-client.service
echo "✅ DNS Port 53 Tunnel Client is ONLINE!"
`;
    }

    // Retain the existing API type for the IPv4 forwarding mode.
    return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — Native Linux IPTables IP Forwarding
# ====================================================
set -euo pipefail
umask 077
echo "⚙️  Enabling Kernel IPv4 Forwarding..."
sysctl -w net.ipv4.ip_forward=1
install -d /etc/sysctl.d
echo 'net.ipv4.ip_forward=1' > /etc/sysctl.d/90-nyx-forwarding.conf

echo "⚡ Configuring IPTables NAT Forwarding (Port ${targetInboundPort})..."
iptables -t nat -D PREROUTING -p tcp --dport ${targetInboundPort} -j DNAT --to-destination ${kharejIp}:${targetInboundPort} 2>/dev/null || true
iptables -t nat -A PREROUTING -p tcp --dport ${targetInboundPort} -j DNAT --to-destination ${kharejIp}:${targetInboundPort}
iptables -t nat -D POSTROUTING -p tcp -d ${kharejIp} --dport ${targetInboundPort} -j MASQUERADE 2>/dev/null || true
iptables -t nat -A POSTROUTING -p tcp -d ${kharejIp} --dport ${targetInboundPort} -j MASQUERADE

iptables -t nat -D PREROUTING -p udp --dport ${targetInboundPort} -j DNAT --to-destination ${kharejIp}:${targetInboundPort} 2>/dev/null || true
iptables -t nat -A PREROUTING -p udp --dport ${targetInboundPort} -j DNAT --to-destination ${kharejIp}:${targetInboundPort}
iptables -t nat -D POSTROUTING -p udp -d ${kharejIp} --dport ${targetInboundPort} -j MASQUERADE 2>/dev/null || true
iptables -t nat -A POSTROUTING -p udp -d ${kharejIp} --dport ${targetInboundPort} -j MASQUERADE

echo "===================================================="
echo "✅ Native IP Forwarding configured from Iran to Kharej (${kharejIp}:${targetInboundPort})!"
echo "===================================================="
`;
  }

  /**
   * Generates a 1-click Linux command script for setting up the Kharej End Node side of the tunnel
   */
  static generateKharejScript(params: TunnelParams): string {
    validateParams(params);
    const { kharejIp, tunnelPort, targetInboundPort, secret, tunnelType, whiteDomain } = params;

    if (tunnelType === 'GOST') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — Kharej Server Tunnel Listener (Gost v3)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing Gost v3 on Kharej Server..."
${gostInstall}

echo "⚙️  [2/3] Configuring Nyx Gost Listener Service (Port ${tunnelPort})..."
cat <<EOF > /etc/systemd/system/nyx-gost-server.service
[Unit]
Description=Nyx Gost Listener Service
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/gost -L=relay+mws://nyx:${secret}@:${tunnelPort}/127.0.0.1:${targetInboundPort}
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting & Enabling Systemd Service..."
systemctl daemon-reload
systemctl enable nyx-gost-server.service
systemctl restart nyx-gost-server.service

echo "===================================================="
echo "✅ Kharej Gost Listener is ONLINE on Port ${tunnelPort}!"
echo "📡 The relay forwards connections to the local Xray inbound."
echo "===================================================="
`;
    }

    if (tunnelType === 'RATHOLE') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — Xray host (Rathole Client)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing Rathole Client..."
${ratholeInstall}

echo "⚙️  [2/3] Creating Rathole Client Configuration..."
cat <<EOF > /opt/rathole/client.toml
[client]
remote_addr = "${authority(params.iranIp)}:${tunnelPort}"
default_token = "${secret}"

[client.services.nyx_v2ray]
type = "tcp"
local_addr = "127.0.0.1:${targetInboundPort}"
EOF

cat <<EOF > /etc/systemd/system/nyx-rathole-client.service
[Unit]
Description=Nyx Rathole Client Tunnel
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/rathole
ExecStart=/opt/rathole/rathole /opt/rathole/client.toml
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting Systemd Service..."
systemctl daemon-reload
systemctl enable nyx-rathole-client.service
systemctl restart nyx-rathole-client.service

echo "===================================================="
echo "✅ Nyx Rathole Client Tunnel is ONLINE!"
echo "📡 The client connects to the relay at ${params.iranIp}."
echo "===================================================="
`;
    }

    if (tunnelType === 'ICMP_TUNNEL') {
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — ICMP Ping Tunnel Server (Kharej Node)
# ====================================================
set -euo pipefail
umask 077
echo "🚀 [1/3] Installing PingTunnel on Kharej Server..."
mkdir -p /opt/pingtunnel && cd /opt/pingtunnel
apt-get update -qq && apt-get install -y -qq wget unzip
wget -q https://github.com/esrrhs/pingtunnel/releases/latest/download/pingtunnel_linux_amd64.zip
unzip -o -q pingtunnel_linux_amd64.zip && chmod +x pingtunnel

echo "⚙️  [2/3] Configuring Kernel ICMP..."
sysctl -w net.ipv4.icmp_echo_ignore_all=1
sed -i '/net.ipv4.icmp_echo_ignore_all/d' /etc/sysctl.conf
echo "net.ipv4.icmp_echo_ignore_all=1" >> /etc/sysctl.conf

cat <<EOF > /etc/systemd/system/nyx-pingtunnel-server.service
[Unit]
Description=Nyx ICMP PingTunnel Server
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/pingtunnel
ExecStart=/opt/pingtunnel/pingtunnel -type server -key ${secret}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

echo "⚡ [3/3] Starting PingTunnel Server..."
systemctl daemon-reload
systemctl enable nyx-pingtunnel-server.service
systemctl restart nyx-pingtunnel-server.service
echo "===================================================="
echo "✅ ICMP Ping Tunnel Server is ONLINE!"
echo "===================================================="
`;
    }

    if (tunnelType === 'WHITE_DNS_TUNNEL') {
      const domain = whiteDomain;
      return `#!/bin/bash
# ====================================================
# 🔥 Nyx Panel — White DNS Tunnel Server (Kharej Node)
# ====================================================
set -euo pipefail
umask 077
install -d -m 700 /opt/dnstt
cd /opt/dnstt
command -v go >/dev/null || { echo "Install Go 1.21 or newer." >&2; exit 1; }
GOBIN=/opt/dnstt go install www.bamsoftware.com/git/dnstt.git/dnstt-server@${dnsttVersion}

if [ ! -f key.priv ]; then
  ./dnstt-server -gen-key -privkey-file key.priv -pubkey-file key.pub
fi

cat <<EOF > /etc/systemd/system/nyx-dnstt-server.service
[Unit]
Description=Nyx dnstt Server Tunnel
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/dnstt
ExecStart=/opt/dnstt/dnstt-server -udp :53 -privkey-file /opt/dnstt/key.priv ${domain} 127.0.0.1:${targetInboundPort}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable nyx-dnstt-server.service
systemctl restart nyx-dnstt-server.service
echo "Copy /opt/dnstt/key.pub to the relay. Keep key.priv on this host."
`;
    }

    return `echo "Check that the target service listens on port ${targetInboundPort}."`;
  }

  /**
   * Generates a human-readable step-by-step guide for tunnel setup
   */
  static generateStepByStepGuide(params: TunnelParams) {
    validateParams(params);
    const en = params.lang === 'en';
    const { iranIp, kharejIp, targetInboundPort, tunnelType } = params;
    const steps = [{
      title: en ? 'Apply the generated scripts' : 'اجرای اسکریپت‌های تولیدشده',
      iranStep: !en ? `اسکریپت سمت ایران را روی سرور ${iranIp} اجرا کنید.` : `Apply the relay script on ${iranIp}.`,
      kharejStep: !en ? `اسکریپت سمت خارج را روی سرور ${kharejIp} اجرا کنید.` : `Apply the Xray host script on ${kharejIp}.`
    }, {
      title: en ? 'Test a connection' : 'آزمایش اتصال',
      iranStep: !en ? `در کانفیگ کلاینت، آدرس اتصال را ${iranIp} و پورت را ${targetInboundPort} قرار دهید.`
        : `In the client profile, set the connection address to ${iranIp} and port to ${targetInboundPort}.`,
      kharejStep: !en ? `فعال بودن اینباند Xray روی پورت ${targetInboundPort} را بررسی کنید.`
        : `Confirm that Xray is listening on port ${targetInboundPort}.`
    }];
    if (tunnelType === 'RATHOLE') {
      steps[0].iranStep += en ? ` Start here and allow TCP ports ${params.tunnelPort} and ${targetInboundPort}.`
        : ` ابتدا این سمت را اجرا کنید و دو پورت TCP ${params.tunnelPort} و ${targetInboundPort} را باز کنید.`;
    }
    if (tunnelType === 'WHITE_DNS_TUNNEL') {
      steps[0].iranStep += en ? ' Copy /opt/dnstt/key.pub from the Xray host into /opt/dnstt/key.pub here before running the relay script.'
        : ' پیش از اجرا، فایل /opt/dnstt/key.pub را از سرور خارج به همان مسیر روی سرور ایران کپی کنید.';
      steps[0].kharejStep += en ? ' Start here and delegate the tunnel domain to this server on UDP port 53.'
        : ' ابتدا این سمت را اجرا و دامنهٔ تونل را در DNS به این سرور روی UDP پورت ۵۳ واگذار کنید.';
    }
    return { steps };
  }
}
