import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

/** Root directory for all devlens state (profile, state.json, last snapshot, reports). */
export function homeDir() {
  return process.env.DEVLENS_HOME || path.join(os.homedir(), '.devlens');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function profileDir() {
  return path.join(homeDir(), 'profile');
}

export function statePath() {
  return path.join(homeDir(), 'state.json');
}

export function lastSnapshotPath() {
  return path.join(homeDir(), 'last.json');
}

export function reportsDir() {
  return ensureDir(path.join(homeDir(), 'reports'));
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

export function readState() {
  return readJson(statePath(), {}) || {};
}

export function updateState(patch) {
  const next = { ...readState(), ...patch };
  writeJson(statePath(), next);
  return next;
}

export function writeLastSnapshot(snapshot) {
  writeJson(lastSnapshotPath(), snapshot);
}

export function readLastSnapshot() {
  return readJson(lastSnapshotPath(), null);
}
