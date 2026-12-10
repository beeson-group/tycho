const DATABASE = "tycho";
const STORE = "objects";

const opened = () =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const done = (database, mode, act) =>
  new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE, mode);
    const request = act(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = transaction.onabort = () => reject(transaction.error);
  }).finally(() => database.close());

export const keep = async (identifier, carried) =>
  done(await opened(), "readwrite", (store) => store.put(carried, identifier));

export const take = async (identifier) =>
  done(await opened(), "readonly", (store) => store.get(identifier));

export const drop = async (identifier) =>
  done(await opened(), "readwrite", (store) => store.delete(identifier));
