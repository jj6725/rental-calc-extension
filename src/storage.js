import { DEFAULT_SETTINGS } from './defaults.js';

const SETTINGS_KEY = 'settings';
const PROPS_KEY = 'properties';

export async function getSettings() {
  const { [SETTINGS_KEY]: s } = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(s || {}) };
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

/** @returns {Promise<Record<string, object>>} keyed by listing URL */
export async function getProperties() {
  const { [PROPS_KEY]: p } = await chrome.storage.local.get(PROPS_KEY);
  return p || {};
}

export async function saveProperty(key, property) {
  const all = await getProperties();
  all[key] = { ...property, savedAt: property.savedAt || Date.now(), updatedAt: Date.now() };
  await chrome.storage.local.set({ [PROPS_KEY]: all });
  return all[key];
}

export async function deleteProperty(key) {
  const all = await getProperties();
  delete all[key];
  await chrome.storage.local.set({ [PROPS_KEY]: all });
}

/** Strip query/hash so revisiting a listing finds the same record. */
export function propertyKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/$/, '');
  } catch {
    return url || '';
  }
}
