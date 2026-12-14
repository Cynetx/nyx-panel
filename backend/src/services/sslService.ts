/**
 * Nyx Panel SSL & Let's Encrypt Certificate Management Engine
 * Developed by Cynet Security Team (cynetx)
 */
import fs from 'fs';
import path from 'path';
import dns from 'dns';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';

const run = promisify(execFile);
import { PrismaClient } from '@prisma/client';

export interface DnsCheckResult {
  domain: string;
  resolvedIps: string[];
  serverIp: string;
  isMatched: boolean;
  message: string;
}

export interface CertInfo {
  domain: string;
  certPath: string;
  keyPath: string;
  issuer: string;
  expireDate: Date | null;
  daysRemaining: number | null;
  isValid: boolean;
  status: string;
}

const getCertsDir = () => path.join(process.env.DATA_DIR || path.join(process.cwd(), 'bin'), 'certs');

function certificateDomain(value: string): string {
  const host = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (host.length > 253 || !host.includes('.') ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Enter a fully qualified certificate hostname.');
  }
  return host;
}

export class SslService {
  /**
   * Checks whether the domain DNS A/AAAA record points to the server's public IP
   */
  static async checkDomainDns(domain: string, serverIp: string): Promise<DnsCheckResult> {
    const cleanDomain = certificateDomain(domain);
    let resolvedIps: string[] = [];

    try {
      const ipv4s = await dns.promises.resolve4(cleanDomain).catch(() => []);
      const ipv6s = await dns.promises.resolve6(cleanDomain).catch(() => []);
      resolvedIps = [...ipv4s, ...ipv6s];
    } catch (err: any) {
      // DNS query error
    }

    const cleanServerIp = serverIp.trim();
    const isMatched = resolvedIps.some(ip => ip === cleanServerIp);

    let message = '';
    if (resolvedIps.length === 0) {
      message = `هیچ رکورد DNS برای دامنه ${cleanDomain} یافت نشد. لطفاً در پنل دامنه خود یک رکورد A با مقدار IP سرور (${cleanServerIp}) بسازید.`;
    } else if (isMatched) {
      message = `دامنه ${cleanDomain} با موفقیت به IP سرور (${resolvedIps.join(', ')}) متصل است.`;
    } else {
      message = `دامنه ${cleanDomain} به IP (${resolvedIps.join(', ')}) متصل است در حالی که IP سرور ${cleanServerIp} است.`;
    }

    return {
      domain: cleanDomain,
      resolvedIps,
      serverIp: cleanServerIp,
      isMatched,
      message
    };
  }

  /**
   * Parses X509 Certificate string to extract issuer, expiry, and validity
   */
  static parseCertificateInfo(certContent: string): { issuer: string; expireDate: Date | null; daysRemaining: number | null; isValid: boolean } {
    try {
      const x509 = new crypto.X509Certificate(certContent);
      const validTo = new Date(x509.validTo);
      const now = new Date();
      const diffTime = validTo.getTime() - now.getTime();
      const daysRemaining = Math.floor(diffTime / (1000 * 60 * 60 * 24));
      const isValid = diffTime > 0 && Date.parse(x509.validFrom) <= now.getTime();

      let issuerName = x509.issuer;
      if (issuerName.includes("Let's Encrypt")) issuerName = "Let's Encrypt";
      else if (issuerName.includes("Cloudflare")) issuerName = "Cloudflare Inc";
      else if (issuerName.includes("ZeroSSL")) issuerName = "ZeroSSL";
      else if (issuerName.includes("DigiCert")) issuerName = "DigiCert";
      else if (x509.subject === x509.issuer) issuerName = "Self-Signed (خودامضا)";

      return {
        issuer: issuerName,
        expireDate: validTo,
        daysRemaining: Math.max(0, daysRemaining),
        isValid
      };
    } catch (err) {
      return {
        issuer: 'Unknown',
        expireDate: null,
        daysRemaining: null,
        isValid: false
      };
    }
  }

  /**
   * Saves a custom or uploaded SSL Certificate & Key pair
   */
  static async saveCertificate(
    prisma: PrismaClient,
    domain: string,
    certPem: string,
    keyPem: string,
    issuerOverride?: string
  ): Promise<CertInfo> {
    const cleanDomain = certificateDomain(domain);
    const certInfo = this.parseCertificateInfo(certPem);
    const certificate = new crypto.X509Certificate(certPem);
    if (!certInfo.isValid || !certificate.checkHost(cleanDomain) ||
        !certificate.checkPrivateKey(crypto.createPrivateKey(keyPem))) {
      throw new Error('Certificate validity, hostname or private key mismatch.');
    }
    const targetDir = path.join(getCertsDir(), cleanDomain);
    fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    const versionDir = fs.mkdtempSync(path.join(targetDir, 'pair-'));
    const certPath = path.join(versionDir, 'fullchain.pem');
    const keyPath = path.join(versionDir, 'privkey.pem');
    fs.writeFileSync(certPath, certPem.trim(), { mode: 0o600 });
    fs.writeFileSync(keyPath, keyPem.trim(), { mode: 0o600 });

    const finalIssuer = issuerOverride || certInfo.issuer;

    await prisma.$transaction([prisma.certificate.upsert({
      where: { domain: cleanDomain },
      update: {
        certPath,
        keyPath,
        issuer: finalIssuer,
        expireDate: certInfo.expireDate,
        status: certInfo.isValid ? 'VALID' : 'EXPIRED',
        autoRenew: Boolean(issuerOverride),
        lastError: null
      },
      create: {
        domain: cleanDomain,
        certPath,
        keyPath,
        issuer: finalIssuer,
        expireDate: certInfo.expireDate,
        status: certInfo.isValid ? 'VALID' : 'EXPIRED',
        autoRenew: Boolean(issuerOverride)
      }
    }),

    // Auto-update all matching Inbounds having this domain or SNI
    prisma.inbound.updateMany({
      where: {
        OR: [
          { customDomain: cleanDomain },
          { sni: cleanDomain }
        ]
      },
      data: {
        certPath,
        keyPath,
        certIssuer: finalIssuer,
        certExpireDate: certInfo.expireDate
      }
    })]);

    return {
      domain: cleanDomain,
      certPath,
      keyPath,
      issuer: finalIssuer,
      expireDate: certInfo.expireDate,
      daysRemaining: certInfo.daysRemaining,
      isValid: certInfo.isValid,
      status: certInfo.isValid ? 'VALID' : 'EXPIRED'
    };
  }

  /**
   * Requests a real Let's Encrypt certificate using acme.sh or standalone ACME client
   */
  static async requestLetsEncrypt(
    prisma: PrismaClient,
    domain: string,
    serverIp: string,
    email?: string
  ): Promise<CertInfo> {
    const cleanDomain = certificateDomain(domain);
    console.log(`[SSL Service] 🔒 Initiating Let's Encrypt certificate issuance for domain: ${cleanDomain}`);

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid ACME account email.');

    fs.mkdirSync(getCertsDir(), { recursive: true, mode: 0o700 });
    const staging = path.join(getCertsDir(), cleanDomain, 'acme');
    fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
    const certPath = path.join(staging, 'fullchain.pem');
    const keyPath = path.join(staging, 'privkey.pem');
    const localBin = path.join(process.env.HOME || '/root', '.acme.sh', 'acme.sh');
    const bin = fs.existsSync(localBin) ? localBin : 'acme.sh';
    await run(bin, ['--issue', '--standalone', '-d', cleanDomain, '--server', 'letsencrypt',
      ...(email ? ['--accountemail', email] : []), '--keylength', 'ec-256', '--force'], { timeout: 90000 });
    await run(bin, ['--install-cert', '-d', cleanDomain, '--ecc', '--fullchain-file',
      certPath, '--key-file', keyPath], { timeout: 30000 });
    return await this.saveCertificate(prisma, cleanDomain, fs.readFileSync(certPath, 'utf8'),
      fs.readFileSync(keyPath, 'utf8'), "Let's Encrypt (ECC)");
  }

  /**
   * Lists all registered certificates from database and disk
   */
  static async listCertificates(prisma: PrismaClient): Promise<CertInfo[]> {
    const certs = await prisma.certificate.findMany({
      orderBy: { createdAt: 'desc' }
    });

    const results: CertInfo[] = [];

    for (const c of certs) {
      let daysRemaining: number | null = null;
      let isValid = false;

      if (fs.existsSync(c.certPath)) {
        try {
          const content = fs.readFileSync(c.certPath, 'utf8');
          const info = this.parseCertificateInfo(content);
          daysRemaining = info.daysRemaining;
          isValid = info.isValid;
        } catch (e) {}
      }

      results.push({
        domain: c.domain,
        certPath: c.certPath,
        keyPath: c.keyPath,
        issuer: c.issuer,
        expireDate: c.expireDate,
        daysRemaining,
        isValid,
        status: isValid ? 'VALID' : 'EXPIRED'
      });
    }

    return results;
  }

  /**
   * Starts a background daemon that periodically checks certificate expiration and auto-renews
   */
  static startAutoRenewDaemon(prisma: PrismaClient, reloadXrayCallback: () => Promise<void>, intervalMs: number = 86400000) {
    console.log('[SSL Service] 🔄 Automated Certificate Renewal Daemon started (Checking every 24h)...');

    const checkAndRenew = async () => {
      try {
        const certs = await prisma.certificate.findMany({ where: { autoRenew: true } });
        let renewedCount = 0;

        for (const c of certs) {
          if (!c.issuer.startsWith("Let's Encrypt") || !fs.existsSync(c.certPath)) continue;
          try {
            const content = fs.readFileSync(c.certPath, 'utf8');
            const info = this.parseCertificateInfo(content);
            // Renew if less than 30 days left
            if (info.daysRemaining !== null && info.daysRemaining <= 30) {
              console.log(`[SSL Service] Certificate for ${c.domain} is expiring in ${info.daysRemaining} days. Renewing...`);
              await this.requestLetsEncrypt(prisma, c.domain, '127.0.0.1');
              renewedCount++;
            }
          } catch (err: any) {
            console.error(`[SSL Service] Error renewing cert for ${c.domain}:`, err.message);
          }
        }

        if (renewedCount > 0) {
          console.log(`[SSL Service] ✅ Renewed ${renewedCount} certificates. Gracefully reloading Xray core...`);
          await reloadXrayCallback();
        }
      } catch (err: any) {
        console.error('[SSL Service] Auto-renewal check failed:', err.message);
      }
    };

    setInterval(checkAndRenew, intervalMs);
    // Initial check after 30 seconds
    setTimeout(checkAndRenew, 30000);
  }
}
