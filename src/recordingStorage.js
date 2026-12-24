const DATABASE_NAME = 'mini-mpc-recordings';
const DATABASE_VERSION = 1;
const STORE_NAME = 'recordings';

let databasePromise;

function openDatabase() {
  if (databasePromise) return databasePromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Le stockage local n’est pas disponible dans ce navigateur.'));
  }

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error('Impossible d’ouvrir le stockage des enregistrements.'));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error('Le stockage des enregistrements est bloqué par un autre onglet.'));
    };
  });

  return databasePromise;
}

export async function loadRecordings() {
  const database = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly');
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      resolve(request.result.sort((a, b) => b.createdAt - a.createdAt));
    };
    request.onerror = () => {
      reject(request.error || new Error('Impossible de charger les enregistrements.'));
    };
  });
}

export async function saveRecording(recording) {
  const database = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(recording);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => {
      reject(transaction.error || new Error('Impossible de sauvegarder cet enregistrement.'));
    };
    transaction.onabort = () => {
      reject(transaction.error || new Error('La sauvegarde de cet enregistrement a été annulée.'));
    };
  });
}

export async function deleteRecording(id) {
  const database = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => {
      reject(transaction.error || new Error('Impossible de supprimer cet enregistrement.'));
    };
    transaction.onabort = () => {
      reject(transaction.error || new Error('La suppression de cet enregistrement a été annulée.'));
    };
  });
}
