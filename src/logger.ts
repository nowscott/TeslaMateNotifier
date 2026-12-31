import { fmtCstFull } from './time.js';

function ts(): string {
  return fmtCstFull(new Date());
}

export const logger = {
  info(...args: unknown[]): void {
    console.log(ts(), ...args);
  },
  warn(...args: unknown[]): void {
    console.warn(ts(), 'WARN', ...args);
  },
  error(...args: unknown[]): void {
    console.error(ts(), 'ERROR', ...args);
  },
};