/**
 * backupRepository.js — One-Click Backup & Restore for Unreal Talker Pro
 * Exports/imports full extension state: Settings, CRM Leads, Products, Templates, Media Vault, Logs.
 */

export async function createBackup() {
  return new Promise(resolve => {
    chrome.storage.local.get(null, allData => {
      const backup = {
        app: 'Unreal Talker Pro',
        version: '2.5.0',
        meta: {
          app: 'Unreal Talker Pro',
          version: '2.5.0',
          exportedAt: new Date().toISOString(),
        },
        exportedAt: new Date().toISOString(),
        data: allData || {}
      };
      resolve(backup);
    });
  });
}

export async function exportFullBackup(options = {}) {
  const backup = await createBackup();
  if (typeof document !== 'undefined' && options.triggerDownload !== false) {
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `unreal_talker_pro_backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }
  return backup;
}

export async function restoreBackup(backupObject) {
  if (!backupObject || typeof backupObject !== 'object' || !backupObject.data) {
    throw new Error('Invalid backup file format.');
  }

  return new Promise((resolve, reject) => {
    chrome.storage.local.set(backupObject.data, () => {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        const keysRestored = Object.keys(backupObject.data).length;
        resolve({ success: true, keysRestored });
      }
    });
  });
}

export const importFullBackup = restoreBackup;
