export interface StoredDevice {
  gameId: string;
  deviceId: string;
  credential: string;
  label: string;
}

const DB_NAME = 'geo-game-devices';
const DB_VERSION = 1;
const STORE = 'devices';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存设备凭证'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'gameId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('无法打开本地凭证存储'));
    request.onblocked = () => reject(new Error('本地凭证存储被其他页面占用'));
  });
}

export async function loadStoredDevice(gameId: string): Promise<StoredDevice | null> {
  const db = await openDb();
  try {
    return await new Promise<StoredDevice | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get(gameId);
      request.onsuccess = () => resolve((request.result as StoredDevice | undefined) ?? null);
      request.onerror = () => reject(request.error ?? new Error('读取设备凭证失败'));
    });
  } finally {
    db.close();
  }
}

export async function saveStoredDevice(device: StoredDevice): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(device);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('保存设备凭证失败'));
      tx.onabort = () => reject(tx.error ?? new Error('保存设备凭证被中止'));
    });
  } finally {
    db.close();
  }
}

export async function clearStoredDevice(gameId: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(gameId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('清除设备凭证失败'));
    });
  } finally {
    db.close();
  }
}
