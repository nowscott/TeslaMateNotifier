import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';

export interface AppState {
  flags?:import('./alerts.js').Flags;
  trip: { lastDriveId: number | null };
  charge: { lastChargeId: number | null; startNotifiedId: number | null };
  weekly: { lastSlotKey: string | null };
  periods?: Record<string, string>;
  pending?: Record<string, { key: string; done: string[]; failures: number; next: number }>;
}

function defaultState(): AppState {
  return {
    trip: { lastDriveId: null },
    charge: { lastChargeId: null, startNotifiedId: null },
    weekly: { lastSlotKey: null },
  };
}

/** JSON 状态文件：原子写（tmp + rename），进程挂了也不会写坏 */
export class StateStore {
  private file: string;
  private state: AppState = defaultState();

  constructor(
    readonly carId = 1,
    readonly carName = '',
    readonly multiple = false,
  ) {
    this.file = path.join(config.dataDir, carId === 1 ? 'state.json' : `state-${carId}.json`);
  }

  async load(): Promise<AppState> {
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<AppState>;
      const ids = [raw.trip?.lastDriveId, raw.charge?.lastChargeId, raw.charge?.startNotifiedId];
      const slot = raw.weekly?.lastSlotKey;
      if (
        ids.some((id) => id !== null && (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0)) ||
        (slot !== null && (typeof slot !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(slot)))
      ) {
        throw new Error('state.json 格式错误，请检查或恢复备份');
      }
      this.state = raw as AppState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      this.state = defaultState();
    }
    return this.state;
  }

  get(): AppState {
    return this.state;
  }

  async save(): Promise<void> {
    await mkdir(config.dataDir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    await rename(tmp, this.file);
  }
}
