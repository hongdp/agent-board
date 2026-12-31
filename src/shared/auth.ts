import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_DATA_DIR = path.join(os.homedir(), '.local', 'share', 'agent-board');
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 8788;
export const DEFAULT_BOARD_URL = `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;

export function resolveDataDir(): string {
  const raw = process.env.AGENT_BOARD_DATA_DIR?.trim();
  return path.resolve(raw && raw.length > 0 ? raw : DEFAULT_DATA_DIR);
}

export function resolveNodeId(): string {
  const raw = process.env.AGENT_BOARD_NODE_ID?.trim();
  return raw && raw.length > 0 ? raw : os.hostname();
}

export function resolveBoardUrl(): string {
  const raw = process.env.AGENT_BOARD_URL?.trim() || DEFAULT_BOARD_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid AGENT_BOARD_URL');
  }
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error('AGENT_BOARD_URL must target http://127.0.0.1 or http://localhost');
  }
  return parsed.origin;
}

export function resolveTokenPath(dataDir = resolveDataDir()): string {
  return path.join(dataDir, 'token');
}

export interface LoadTokenOptions {
  dataDir?: string;
  createIfMissing?: boolean;
}

// TODO(security): Single-user localhost daemon uses a 0600 CSPRNG bearer token file instead of
// OAuth/MFA/TLS because traffic never leaves 127.0.0.1. Add mTLS/OIDC if ever exposed beyond loopback.
export function loadOrCreateToken(options: LoadTokenOptions = {}): string {
  const envToken = process.env.AGENT_BOARD_TOKEN?.trim();
  if (envToken && envToken.length >= 16) {
    return envToken;
  }

  const dataDir = options.dataDir ?? resolveDataDir();
  const tokenPath = resolveTokenPath(dataDir);

  if (fs.existsSync(tokenPath)) {
    const fileToken = fs.readFileSync(tokenPath, 'utf-8').trim();
    if (fileToken.length < 16) {
      throw new Error('Agent Board token file is invalid or too short');
    }
    return fileToken;
  }

  if (!options.createIfMissing) {
    throw new Error(`Agent Board token not found at ${tokenPath}. Start the daemon first or set AGENT_BOARD_TOKEN.`);
  }

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, `${generated}\n`, { encoding: 'utf-8', mode: 0o600 });
  fs.chmodSync(tokenPath, 0o600);
  // Log only non-secret status notice
  console.error(`[agent-board] Generated new bearer token at ${tokenPath} (mode 0600)`);
  return generated;
}

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/.exec(authHeader.trim());
  return match ? match[1] : null;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashScopedToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf-8').digest('hex');
}

export function generateScopedToken(): { rawToken: string; tokenPrefix: string; tokenHash: string } {
  const rawToken = `abg_${crypto.randomBytes(32).toString('hex')}`;
  return {
    rawToken,
    tokenPrefix: rawToken.slice(0, 12),
    tokenHash: hashScopedToken(rawToken),
  };
}

export function verifyBearerHeader(authHeader: string | undefined, expectedToken: string): boolean {
  const provided = extractBearerToken(authHeader);
  if (!provided) return false;
  return timingSafeEqualStrings(provided, expectedToken);
}
