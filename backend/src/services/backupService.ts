import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { sendAdminDocument, sendAdminNotification } from './telegramBot';

export interface BackupResult {
  filePath: string;
  fileName: string;
  fileSize: number;
  userCount: number;
  inboundCount: number;
  sha256: string;
}

export class BackupService {
  private static isBackupDaemonRunning: boolean = false;
  private static backupIntervalTimer: NodeJS.Timeout | null = null;

  /**
   * Generates a safe point-in-time backup copy of the SQLite database
   */
  static async createBackup(prisma: PrismaClient): Promise<BackupResult> {
    const backupDir = path.join(process.env.DATA_DIR || process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const fileName = `nyx-backup-${crypto.randomUUID()}.db`;
    const destPath = path.join(backupDir, fileName);
    fs.closeSync(fs.openSync(destPath, 'wx', 0o600));
    try {
      await prisma.$executeRaw`VACUUM INTO ${destPath}`;
    } catch (err) {
      fs.unlinkSync(destPath);
      throw err;
    }

    const stats = fs.statSync(destPath);
    const fileBuffer = fs.readFileSync(destPath);
    const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');

    const userCount = await prisma.user.count();
    const inboundCount = await prisma.inbound.count();

    console.log(`[Backup Service] 📦 Created database backup: ${fileName} (${(stats.size / 1024).toFixed(1)} KB, Users: ${userCount}, Inbounds: ${inboundCount})`);

    return {
      filePath: destPath,
      fileName,
      fileSize: stats.size,
      userCount,
      inboundCount,
      sha256
    };
  }

  /**
   * Restores database from a backup file buffer or path
   */
  static async restoreBackup(
    prisma: PrismaClient,
    sourceFilePath: string,
    reloadXrayCore: () => Promise<void>
  ): Promise<{ userCount: number; inboundCount: number }> {
    if (!fs.statSync(sourceFilePath).isFile()) throw new Error('Backup file is unavailable.');
    const source = new PrismaClient({ datasources: { db: { url: 'file:' + path.resolve(sourceFilePath) } } });
    try {
      // Read all tables before changing the live database. A malformed or incompatible backup
      // fails here. Keep live connections on their original database inode throughout restore.
      const [users, inbounds, nodes, certs, settings] = await source.$transaction([
        source.user.findMany(), source.inbound.findMany(), source.node.findMany(),
        source.certificate.findMany(), source.systemSetting.findMany()
      ]);
      await this.createBackup(prisma);
      await prisma.$transaction(async tx => {
        await tx.user.deleteMany();
        await tx.inbound.deleteMany();
        await tx.node.deleteMany();
        await tx.certificate.deleteMany();
        await tx.systemSetting.deleteMany();
        for (const data of users) await tx.user.create({ data });
        for (const data of inbounds) await tx.inbound.create({ data });
        for (const data of nodes) await tx.node.create({ data });
        for (const data of certs) await tx.certificate.create({ data });
        for (const data of settings) await tx.systemSetting.create({ data });
      }, { timeout: 120000 });
      try {
        await reloadXrayCore();
      } catch {
        throw new Error('Database restored, but Xray could not apply it. The pre-restore backup is in backups/.');
      }
      return { userCount: users.length, inboundCount: inbounds.length };
    } finally {
      await source.$disconnect();
    }
  }

  /**
   * Performs backup and sends document directly to Telegram Admin Chat
   */
  static async sendBackupToTelegram(prisma: PrismaClient): Promise<BackupResult> {
    if (!process.env.ADMIN_CHAT_ID) throw new Error('BOT_NOT_CONFIGURED');
    const backup = await this.createBackup(prisma);
    const caption = `📦 <b>[Nyx Database Backup / بکاپ اتوماتیک دیتابیس]</b>\n\n` +
      `👤 <b>Total Users:</b> ${backup.userCount}\n` +
      `🌐 <b>Total Inbounds:</b> ${backup.inboundCount}\n` +
      `📅 <b>Date:</b> ${new Date().toLocaleTimeString('fa-IR')} - ${new Date().toLocaleDateString('fa-IR')}\n` +
      `🔒 <b>SHA256:</b> <code>${backup.sha256.slice(0, 16)}...</code>\n\n` +
      `<i>To restore this backup, simply upload/forward this .db file to the Telegram bot!</i>`;

    const sent = await sendAdminDocument(backup.filePath, backup.fileName, caption);
    if (!sent) {
      throw new Error('BOT_NOT_CONFIGURED');
    }
    return backup;
  }

  /**
   * Starts daily automated backup daemon
   */
  static startBackupDaemon(prisma: PrismaClient, intervalMs: number = 86400000) {
    if (this.isBackupDaemonRunning) return;
    this.isBackupDaemonRunning = true;
    console.log(`[Backup Service] Automated Telegram backup daemon started (Runs every ${intervalMs / 3600000}h)...`);

    // Run initial backup 30 seconds after server startup
    setTimeout(() => {
      this.sendBackupToTelegram(prisma).catch(() => {});
    }, 30000);

    this.backupIntervalTimer = setInterval(() => {
      this.sendBackupToTelegram(prisma).catch(() => {});
    }, intervalMs);
  }
}
