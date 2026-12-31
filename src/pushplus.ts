import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

export interface PushResult {
  code: number;
  msg: string;
  data?: string;
}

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

/** 发送一条 Pushplus 消息；非 200 或网络失败都抛异常，由调用方决定是否重试 */
export async function push(title: string, content: string, template: 'markdown' | 'html' = 'markdown'): Promise<PushResult> {
  const token = await getToken();
  const res = await fetch(config.pushplus.api, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, title, content, template }),
    signal: AbortSignal.timeout(config.pushplus.timeoutMs),
  });
  if (!res.ok) throw new Error(`Pushplus HTTP ${res.status}`);
  const data = (await res.json()) as PushResult;
  if (data.code !== 200) throw new Error(`Pushplus 返回 ${data.code}: ${data.msg}`);
  return data;
}
