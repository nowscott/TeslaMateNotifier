import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

let tokenCache: string | null = null;

export async function getToken(): Promise<string> {
  if (tokenCache) return tokenCache;
  let file = config.pushplus.tokenFile;
  if (!file) {
    const candidates = [path.join(config.dataDir, '.pushplus-token'), path.join(process.env.HOME ?? '', '.pushplus-token')];
    const { access } = await import('node:fs/promises');
    for (const c of candidates) {
      try {
        await access(c);
        file = c;
        break;
      } catch {
        /* next */
      }
    }
  }
  if (!file) throw new Error('找不到 Pushplus token 文件（PUSHPLUS_TOKEN_FILE）');
  tokenCache = (await readFile(file, 'utf8')).trim();
  if (!tokenCache) throw new Error('Pushplus token 为空');
  return tokenCache;
}
