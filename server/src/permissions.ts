import fs from 'node:fs';
import path from 'node:path';
import { HOME, getSettings } from './config.ts';
import { checkRoot, type RootAccess } from './scanner.ts';

export interface AccessReport {
  fullDiskAccess: boolean;
  roots: RootAccess[];
  blocked: string[];
  /** macOS is showing a permission prompt for these right now. */
  waiting: string[];
  settingsUrl: string;
}

/** A file only readable with Full Disk Access; a reliable probe. */
function probeFullDiskAccess(): boolean {
  const probe = path.join(HOME, 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db');
  try {
    fs.closeSync(fs.openSync(probe, 'r'));
    return true;
  } catch {
    return false;
  }
}

export async function accessReport(): Promise<AccessReport> {
  const roots = await Promise.all(getSettings().roots.filter((r) => r.enabled).map((r) => checkRoot(r)));
  return {
    fullDiskAccess: probeFullDiskAccess(),
    roots,
    blocked: roots.filter((r) => r.exists && !r.readable && r.error !== 'WAITING').map((r) => r.path),
    waiting: roots.filter((r) => r.error === 'WAITING').map((r) => r.path),
    settingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  };
}
