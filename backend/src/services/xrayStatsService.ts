import { PrismaClient } from '@prisma/client';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { hasRemainingAccess } from './subscriptionService';

const query = promisify(execFile);

export class XrayStatsService {
  private static timer?: NodeJS.Timeout;
  private static previous = new Map<string, bigint>();
  private static queue = Promise.resolve(false);

  static coreStarted() {
    this.previous = new Map();
  }

  static startTrafficSyncLoop(binary: string, db: PrismaClient, interval = 20000, onExpired?: () => Promise<void>) {
    this.stopTrafficSyncLoop();
    const tick = async () => {
      try {
        if (await this.syncTraffic(binary, db)) await onExpired?.();
      } catch {
        console.warn('[Nyx Traffic Sync] Could not synchronize counters or apply updated access.');
      }
    };
    void tick();
    this.timer = setInterval(tick, interval);
  }

  static stopTrafficSyncLoop() {
    clearInterval(this.timer);
  }

  static syncTraffic(binary: string, db: PrismaClient) {
    const counters = this.previous;
    const next = this.queue.then(async () => {
      if (counters !== this.previous) return false;
      const { stdout } = await query(binary, ['api', 'statsquery', '--server=127.0.0.1:10085'], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 });
      const entries: { name: string; value?: string }[] = JSON.parse(stdout || '{}').stat || [];
      const snapshot = new Map<string, bigint>();
      const userTraffic = new Map<string, bigint>();
      const inboundTraffic = new Map<string, bigint>();
      for (const entry of entries) {
        const match = /^(user|inbound)>>>(.*?)>>>traffic>>>(uplink|downlink)$/.exec(entry.name);
        if (!match) continue;
        const [, kind, name] = match;
        const value = BigInt(entry.value || 0);
        snapshot.set(entry.name, value);
        const oldValue = counters.get(entry.name) || 0n;
        const delta = value >= oldValue ? value - oldValue : value;
        if (!delta) continue;
        if (kind === 'inbound' && name.startsWith('inbound-')) {
          const id = name.slice('inbound-'.length);
          inboundTraffic.set(id, (inboundTraffic.get(id) || 0n) + delta);
        } else if (kind === 'user' && !name.startsWith('~')) {
          userTraffic.set(name, (userTraffic.get(name) || 0n) + delta);
        }
      }
      const changed = await db.$transaction(async tx => {
        for (const [username, bytes] of userTraffic) {
          await tx.user.updateMany({ where: { username }, data: { usedDataBytes: { increment: bytes } } });
        }
        for (const [id, bytes] of inboundTraffic) {
          await tx.inbound.updateMany({ where: { id }, data: { usedDataBytes: { increment: bytes } } });
        }
        const activeUsers = await tx.user.findMany({ where: { status: 'ACTIVE' } });
        const enabled = await tx.inbound.findMany({ where: { enabled: true } });
        const expiredUsers = activeUsers.filter(u => !hasRemainingAccess(u)).map(u => u.id);
        const expiredInbounds = enabled.filter(i => !hasRemainingAccess(i)).map(i => i.id);
        if (expiredUsers.length) await tx.user.updateMany({ where: { id: { in: expiredUsers } }, data: { status: 'EXPIRED' } });
        if (expiredInbounds.length) await tx.inbound.updateMany({ where: { id: { in: expiredInbounds } }, data: { enabled: false } });
        return expiredUsers.length + expiredInbounds.length > 0;
      }, { timeout: 30000 });
      for (const [name, value] of snapshot) counters.set(name, value);
      return changed;
    });
    this.queue = next.catch(() => false);
    return next;
  }
}
