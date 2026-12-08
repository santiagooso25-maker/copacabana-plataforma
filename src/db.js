import { planSolutionAssignments } from "./services/solutionAssignment";
const DB_NAME = "copacabana_recortador";
const DB_VERSION = 2;
const QUESTIONS = "questions";
const CONTEXTS = "contexts";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;

      let questionStore;
      if (!db.objectStoreNames.contains(QUESTIONS)) {
        questionStore = db.createObjectStore(QUESTIONS, {
          keyPath: "id",
          autoIncrement: true
        });
        questionStore.createIndex("pdfName", "pdfName", { unique: false });
        questionStore.createIndex("createdAt", "createdAt", { unique: false });
      } else {
        questionStore = tx.objectStore(QUESTIONS);
      }

      if (!questionStore.indexNames.contains("contextId")) {
        questionStore.createIndex("contextId", "contextId", { unique: false });
      }

      if (!db.objectStoreNames.contains(CONTEXTS)) {
        const contextStore = db.createObjectStore(CONTEXTS, {
          keyPath: "id",
          autoIncrement: true
        });
        contextStore.createIndex("pdfName", "pdfName", { unique: false });
        contextStore.createIndex("createdAt", "createdAt", { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function runStore(storeName, mode, executor) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);

    executor(store, resolve, reject);

    tx.oncomplete = () => db.close();
    tx.onerror = () => reject(tx.error);
  }));
}

export function saveQuestion(question) {
  return runStore(QUESTIONS, "readwrite", (store, resolve, reject) => {
    const row = { ...question };

    // IndexedDB usa `id` como keyPath autoincremental. Si la propiedad existe
    // pero vale undefined/null/NaN, Chromium puede rechazar el add() con
    // DataError. Para nuevas preguntas dejamos que IndexedDB genere la clave.
    if (
      row.id === undefined ||
      row.id === null ||
      (typeof row.id === "number" && !Number.isFinite(row.id))
    ) {
      delete row.id;
    }

    const request = store.add(row);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function getQuestionsByPdf(pdfName) {
  return runStore(QUESTIONS, "readonly", (store, resolve, reject) => {
    const request = store.index("pdfName").getAll(pdfName);
    request.onsuccess = () => {
      const rows = request.result.sort((a, b) => {
        const aNum = Number(a.questionNumber);
        const bNum = Number(b.questionNumber);
        if (Number.isFinite(aNum) && Number.isFinite(bNum)) return aNum - bNum;
        return String(a.questionNumber).localeCompare(String(b.questionNumber));
      });
      resolve(rows);
    };
    request.onerror = () => reject(request.error);
  });
}

export function deleteQuestion(id) {
  return runStore(QUESTIONS, "readwrite", (store, resolve, reject) => {
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export function updateQuestionNumber(id, questionNumber) {
  return runStore(QUESTIONS, "readwrite", (store, resolve, reject) => {
    const getRequest = store.get(id);
    getRequest.onsuccess = () => {
      const row = getRequest.result;
      if (!row) return reject(new Error("Pregunta no encontrada"));
      row.questionNumber = questionNumber;
      row.updatedAt = new Date().toISOString();

      const putRequest = store.put(row);
      putRequest.onsuccess = () => resolve();
      putRequest.onerror = () => reject(putRequest.error);
    };
    getRequest.onerror = () => reject(getRequest.error);
  });
}

export function updateQuestionContext(id, contextId, contextTitle) {
  return runStore(QUESTIONS, "readwrite", (store, resolve, reject) => {
    const getRequest = store.get(id);
    getRequest.onsuccess = () => {
      const row = getRequest.result;
      if (!row) return reject(new Error("Pregunta no encontrada"));

      row.contextId = contextId || null;
      row.contextTitle = contextTitle || "";
      row.updatedAt = new Date().toISOString();

      const putRequest = store.put(row);
      putRequest.onsuccess = () => resolve();
      putRequest.onerror = () => reject(putRequest.error);
    };
    getRequest.onerror = () => reject(getRequest.error);
  });
}

export function saveContext(context) {
  return runStore(CONTEXTS, "readwrite", (store, resolve, reject) => {
    const row = { ...context };

    if (
      row.id === undefined ||
      row.id === null ||
      (typeof row.id === "number" && !Number.isFinite(row.id))
    ) {
      delete row.id;
    }

    const request = store.add(row);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function getContextsByPdf(pdfName) {
  return runStore(CONTEXTS, "readonly", (store, resolve, reject) => {
    const request = store.index("pdfName").getAll(pdfName);
    request.onsuccess = () => {
      const rows = request.result.sort((a, b) => {
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      });
      resolve(rows);
    };
    request.onerror = () => reject(request.error);
  });
}

export function addPageToContext(id, pageData) {
  return runStore(CONTEXTS, "readwrite", (store, resolve, reject) => {
    const getRequest = store.get(id);

    getRequest.onsuccess = () => {
      const row = getRequest.result;
      if (!row) return reject(new Error("Contexto no encontrado"));

      const pages = Array.isArray(row.pages) ? [...row.pages] : [];
      const alreadyExists = pages.some((page) =>
        Number(page.pageNumber) === Number(pageData.pageNumber) &&
        page.sourceType === pageData.sourceType &&
        (pageData.sourceType !== "selection" ||
          (page.crop && pageData.crop && ["x", "y", "width", "height"].every(
            key => Math.abs(Number(page.crop[key]) - Number(pageData.crop[key])) < 2
          )))
      );

      if (alreadyExists) {
        resolve({ duplicated: true });
        return;
      }

      pages.push(pageData);
      pages.sort((a, b) => Number(a.pageNumber) - Number(b.pageNumber));
      row.pages = pages;
      row.updatedAt = new Date().toISOString();

      const putRequest = store.put(row);
      putRequest.onsuccess = () => resolve({ duplicated: false });
      putRequest.onerror = () => reject(putRequest.error);
    };

    getRequest.onerror = () => reject(getRequest.error);
  });
}

export async function updateContextTitle(id, title) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction([CONTEXTS, QUESTIONS], "readwrite");
    const contextStore = tx.objectStore(CONTEXTS);
    const questionStore = tx.objectStore(QUESTIONS);

    const getRequest = contextStore.get(id);
    getRequest.onsuccess = () => {
      const context = getRequest.result;
      if (!context) {
        reject(new Error("Contexto no encontrado"));
        return;
      }

      context.title = title;
      context.updatedAt = new Date().toISOString();
      contextStore.put(context);

      const linkedRequest = questionStore.index("contextId").getAll(id);
      linkedRequest.onsuccess = () => {
        linkedRequest.result.forEach((question) => {
          question.contextTitle = title;
          question.updatedAt = new Date().toISOString();
          questionStore.put(question);
        });
      };
    };

    getRequest.onerror = () => reject(getRequest.error);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function deleteContext(id) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction([CONTEXTS, QUESTIONS], "readwrite");
    const contextStore = tx.objectStore(CONTEXTS);
    const questionStore = tx.objectStore(QUESTIONS);

    contextStore.delete(id);

    const linkedRequest = questionStore.index("contextId").getAll(id);
    linkedRequest.onsuccess = () => {
      linkedRequest.result.forEach((question) => {
        question.contextId = null;
        question.contextTitle = "";
        question.updatedAt = new Date().toISOString();
        questionStore.put(question);
      });
    };

    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}


export function updateQuestionCorrectAnswer(id, correctAnswer) {
  return runStore(QUESTIONS, "readwrite", (store, resolve, reject) => {
    const getRequest = store.get(id);

    getRequest.onsuccess = () => {
      const row = getRequest.result;
      if (!row) {
        reject(new Error("Pregunta no encontrada"));
        return;
      }

      const normalized = String(correctAnswer || "")
        .trim()
        .toUpperCase();

      row.correctAnswer = /^[A-E]$/.test(normalized)
        ? normalized
        : "";

      row.updatedAt = new Date().toISOString();

      const putRequest = store.put(row);
      putRequest.onsuccess = () => resolve(row.correctAnswer);
      putRequest.onerror = () => reject(putRequest.error);
    };

    getRequest.onerror = () => reject(getRequest.error);
  });
}


export async function clearExamByPdf(pdfName) {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction([QUESTIONS, CONTEXTS], 'readwrite');
    const questionStore = tx.objectStore(QUESTIONS);
    const contextStore = tx.objectStore(CONTEXTS);

    function deleteByIndex(store) {
      const index = store.index('pdfName');
      const request = index.openCursor(IDBKeyRange.only(pdfName));

      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };

      request.onerror = () => reject(request.error);
    }

    deleteByIndex(questionStore);
    deleteByIndex(contextStore);

    tx.oncomplete = () => {
      db.close();
      resolve();
    };

    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

// V34.3: apply only unambiguous, empty keys in a single IndexedDB transaction.
export async function applySolutionKeys(pdfName, candidates, ambiguousNumbers = []) {
  if (!pdfName || !Array.isArray(candidates) || !candidates.length) return [];
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(QUESTIONS, "readwrite");
    const store = tx.objectStore(QUESTIONS);
    const changed = [];
    const request = store.index("pdfName").getAll(pdfName);
    request.onsuccess = () => {
      try {
        const rows = request.result;
        const byId = new Map(rows.map(row => [row.id, row]));
        for (const item of planSolutionAssignments(candidates, rows, ambiguousNumbers)) {
          if (item.state !== "ready") continue;
          const row = byId.get(item.id);
          if (!row || row.correctAnswer) continue;
          store.put({ ...row, correctAnswer: item.letter, updatedAt: new Date().toISOString() });
          changed.push({ id: item.id, correctAnswer: item.letter });
        }
      } catch (error) { tx.abort(); }
    };
    tx.oncomplete = () => { db.close(); resolve(changed); };
    tx.onabort = () => { db.close(); reject(tx.error || new Error("No se pudieron guardar las claves.")); };
  });
}
