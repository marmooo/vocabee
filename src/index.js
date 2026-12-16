/**
 * Vocabee - Index page
 * Progress overview, import/export, and dark mode.
 */

function toggleDarkMode() {
  const html = document.documentElement;
  const current = html.getAttribute("data-bs-theme");
  const next = current === "dark" ? "light" : "dark";
  html.setAttribute("data-bs-theme", next);
  localStorage.setItem("darkMode", next);
}

/**
 * Returns the number of words in a plan level range.
 * @param {number} level
 * @returns {number}
 */
function getPlanSize(level) {
  if (level <= 1800) return 200;
  if (level <= 2600) return 400;
  return 1000;
}

/**
 * Updates a single progress bar for a plan level.
 * @param {number|string} levelKey
 * @param {number} knownCount
 * @param {number} ratePercent
 */
function updatePlanProgress(levelKey, knownCount, ratePercent) {
  const progress = document.getElementById("progress" + levelKey);
  if (!progress) return;

  const max = getPlanSize(Number(levelKey));
  progress.max = max;
  progress.value = knownCount;
  progress.title = Math.ceil(ratePercent) + "%";

  if (ratePercent >= 100) {
    const firstCell = progress.parentNode.parentNode.firstChild;
    firstCell.textContent = "✔️";
  }
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("vocabee");

    request.onsuccess = (event) => resolve(event.target.result);
    request.onerror = () => reject(new Error("Failed to open IndexedDB"));

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains("index")) {
        db.createObjectStore("index", { keyPath: "level" });
      }
      if (!db.objectStoreNames.contains("words")) {
        const wordsStore = db.createObjectStore("words", { keyPath: "lemma" });
        wordsStore.createIndex("level", "level", { unique: false });
      }
    };
  });
}

function getAllIndexEntries(db) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("index", "readonly");
    const request = transaction.objectStore("index").getAll();

    let result = [];
    request.onsuccess = (event) => {
      result = event.target.result;
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = (event) => reject(event);
  });
}

async function loadPlansFromIndexedDB() {
  try {
    const db = await openDatabase();
    const plans = await getAllIndexEntries(db);

    for (const plan of plans) {
      const level = plan.level;
      const known = plan.known || 0;
      const planSize = getPlanSize(level);
      const rate = planSize > 0 ? (known * 100) / planSize : 0;
      updatePlanProgress(level, known, rate);
    }
  } catch (error) {
    console.error("Failed to load plans:", error);
  }
}

function exportIndexedDB(dbName) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const storeNames = Array.from(db.objectStoreNames);
      const transaction = db.transaction(storeNames, "readonly");
      const exportData = {};
      let remaining = storeNames.length;

      if (remaining === 0) {
        resolve(JSON.stringify(exportData, null, 2));
        return;
      }

      for (const storeName of storeNames) {
        const store = transaction.objectStore(storeName);
        const getAllRequest = store.getAll();

        getAllRequest.onsuccess = () => {
          exportData[storeName] = getAllRequest.result;
          remaining -= 1;
          if (remaining === 0) {
            resolve(JSON.stringify(exportData, null, 2));
          }
        };
        getAllRequest.onerror = () => reject(getAllRequest.error);
      }
    };
  });
}

function importIndexedDB(dbName, jsonData) {
  const data = JSON.parse(jsonData);

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName);

    request.onupgradeneeded = () => {
      const db = request.result;
      for (const storeName of Object.keys(data)) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, {
            keyPath: "id",
            autoIncrement: true,
          });
        }
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      const storeNames = Object.keys(data);
      const transaction = db.transaction(storeNames, "readwrite");

      for (const storeName of storeNames) {
        const store = transaction.objectStore(storeName);
        for (const item of data[storeName]) {
          store.put(item);
        }
      }

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };

    request.onerror = () => reject(request.error);
  });
}

function deleteIndexedDB(dbName) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName);

    request.onsuccess = () => {
      alert("データを削除しました。");
      resolve();
    };
    request.onerror = () => {
      alert("データの削除に失敗しました。");
      reject(request.error);
    };
    request.onblocked = () => {
      alert("データの削除がブロックされました。タブを閉じてください。");
    };
  });
}

async function importDB() {
  try {
    const json = await navigator.clipboard.readText();
    await importIndexedDB("vocabee", json);
    alert("データの読み込みに成功しました。");
    location.reload();
  } catch {
    alert("データの読み込みに失敗しました。");
  }
}

async function exportDB() {
  try {
    const json = await exportIndexedDB("vocabee");
    await navigator.clipboard.writeText(json);
    alert("クリップボードにコピーしました。");
  } catch (error) {
    console.error(error);
    alert("エクスポートに失敗しました。");
  }
}

async function deleteDB() {
  await deleteIndexedDB("vocabee");
}

// --- Initialization ---
loadPlansFromIndexedDB();

document.getElementById("toggleDarkMode").onclick = toggleDarkMode;
document.getElementById("importDB").onclick = importDB;
document.getElementById("exportDB").onclick = exportDB;
document.getElementById("deleteDB").onclick = deleteDB;
