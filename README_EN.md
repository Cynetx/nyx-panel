![Nyx Panel, Xray-core management](docs/images/nyx-cover.webp)

# Nyx Panel

Nyx is a self-hosted, bilingual panel for Xray-core. An administrator assigns inbounds, quotas and expiry dates to each account. Subscribers get a stable link they can refresh in their client, plus a web page where they can check usage and pick a configuration format.

[فارسی](README.md) · [What's new and how to upgrade](#upgrade) · [Set up from source](#setup) · [Watch the walkthrough](https://youtu.be/6Ekgxg-eSx8)

<a id="upgrade"></a>

## What's new and how to upgrade

- Subscriptions include only the inbounds assigned to a subscriber. Fractional quotas work, and Xray usage is recorded for each inbound and each user.
- Local traffic tests passed for VLESS REALITY, WebSocket, the exported sing-box and Mihomo profiles, and the GOST, Rathole and DNSTT relays.
- If a change to access permissions fails to apply, Nyx stops Xray so revoked credentials cannot remain active. The health endpoint returns HTTP 503 while the core is stopped.

**Before upgrading**, back up the database and certificate files, then set a unique `ADMIN_PASS`. For a source install, rebuild both packages with `npm ci` and `npm run build`. For Compose, run `docker compose up -d --build` from the repository root. After start-up, check `/health` and refresh a subscription in a test client.

Run `npm test` in `backend` to verify the bundled tests. The device-limit field records account metadata. [Commit history](https://github.com/Cynetx/nyx-panel/commits/main/)

## From a new account to a subscription

1. **Create an inbound.** In **Inbounds**, choose a protocol, listening port and transport. A VLESS inbound, for example, can use TCP with REALITY.
2. **Assign a subscriber.** In **Users**, create an account, select its inbounds and optionally set a quota or expiry date. The table shows each subscriber’s usage alongside their allowance.

![English user management screen showing three demo accounts, their usage, status and subscription actions](docs/images/users-en.webp)

3. **Hand over the link.** Select **Web Portal** to open the subscriber’s page and copy its address. The subscriber can import the subscription URL, scan its QR code or choose the Clash Meta or Sing-box output.

<p align="center"><img src="docs/images/portal-en.webp" width="590" alt="Subscription tab for the demo account atlas, with its example URL and QR code"></p>

*Screenshots show the actual interface populated with sample data. The pictured URL and QR code point to an example domain.*

## Where the two addresses go

In a relay setup, the host serving a subscription can be different from the host carrying the subscriber’s traffic. Nyx lets you configure each address independently.

| Address | What uses it | Example |
| --- | --- | --- |
| Subscription URL | The client fetches fresh configurations here. | `https://sub.example/api/sub/<uuid>` |
| Connection host | The client connects here using an address inside its configuration. | `relay.example` |
| Subscriber page | The subscriber opens this in a browser to see usage, expiry, QR and export options. | `/subinfo/<uuid>` |

<a id="setup"></a>

## Set up from source

Use a dedicated Linux machine with Git, Node.js 22.12+ (22.x) and npm. When run directly, the panel defaults to port `3000`. The initial inbound on a standard server uses port `443`. Xray needs permission to bind that port, and the port must be available.

```bash
git clone https://github.com/Cynetx/nyx-panel.git
cd nyx-panel/frontend
npm ci
npm run build

cd ../backend
export DATABASE_URL="file:$PWD/prisma/dev.db"
touch prisma/dev.db
npm ci
npm run prisma:generate
npm run prisma:push
npm run build

read -rsp 'Panel admin password: ' ADMIN_PASS && echo
export ADMIN_USER=admin ADMIN_PASS
test -n "$ADMIN_PASS" && npm start
```

Open `http://localhost:3000` on the same machine. Sign in as `admin` with the password you entered. The process runs in the foreground and serves both the API and the compiled web interface.

<details>
<summary><b>Deployment and service management</b></summary>

- **Docker Compose.** Set your own `ADMIN_PASS` and review the published ports in the Compose file before running `docker compose up -d --build` from the repository root. The database is stored on the volume mounted at `/data`. [Compose configuration](docker-compose.yml)
- **Linux with systemd.** The installer runs as root and defaults the panel port to `3080`. Allow the selected panel and inbound ports in your firewall. After installation, use `systemctl status nyx` to check the service and `journalctl -u nyx -f` to follow its logs. [Linux installer](install.sh)
- **Windows.** The installer uses an elevated PowerShell session and registers the panel with Task Scheduler. On a fresh installation, both native installers fetch source from the upstream `Cynetx/nyx-panel` repository. [Windows installer](install.ps1)
- **Railway.** The deployment file uses `/health` as its health check. Mount a persistent volume at `/data` to keep the database across deployments. [Railway configuration](railway.json)

</details>

## What the panel manages

| Area | What you can do |
| --- | --- |
| Inbounds and subscriptions | Export individual links and Base64 subscriptions. The sing-box and Clash Meta profiles support TCP, WS and gRPC. Use the individual link for XHTTP. Shared-password Shadowsocks profiles are available through the inbound subscription. |
| Usage and expiry | Read traffic counters from Xray, store usage in SQLite and expire accounts when they reach their quota or expiry date. |
| Network health | Inspect server-side TLS, CDN, DNS and ICMP checks. Enabled inbounds are scored to order the entries in a user subscription. |
| Certificates and outbound traffic | Supply a certificate, request one from Let's Encrypt with an installed `acme.sh` client or configure WARP for outbound traffic. |
| Nodes and relays | Keep an inventory of nodes and generate scripts for both ends of a tunnel in **Tunnels**. |
| Telegram and backups | Configure a bot token and administrator chat ID in **Settings** to receive notifications and database backups in Telegram. |

## Inside the repository

- The [Vue frontend](frontend/src/) contains the [admin views and subscriber portal](frontend/src/components/).
- The [Express server](backend/src/index.ts) handles requests. The [Prisma schema](backend/prisma/schema.prisma) defines users, inbounds, nodes, certificates and settings.
- The [configuration generator](backend/src/xray/configGenerator.ts) builds the server configuration. The [subscription service](backend/src/services/subscriptionService.ts) turns the same records into client-facing exports.

Built by **Cynet Security Team** · [Website](https://cynetx.ir) · [Telegram](https://t.me/cynetx) · [Panel license (MIT)](LICENSE)
