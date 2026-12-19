/**
 * Vocabee - Drill page
 * Word classification (drag & drop) and multiple-choice quiz.
 *
 * Word state convention (kept for compatibility with existing IndexedDB data):
 *   - undefined / falsy : unlearned
 *   - ends with "o"     : known
 *   - ends with "x"     : learning
 *   State is stored as a growing string of "o"/"x" marks (history).
 */

import {
  Carousel,
  Modal,
} from "https://cdn.jsdelivr.net/npm/bootstrap@5.3.8/+esm";

// ---------------------------------------------------------------------------
// Constants & shared state
// ---------------------------------------------------------------------------

const MAX_QUIZ_LENGTH = 20; // Too many questions makes review hard

/** @type {HTMLProgressElement[]} */
const progressBars = document.querySelectorAll("#seqTest progress");

/** Current level (upper bound of the word range, e.g. 200, 400, ...) */
let currentLevel;

/**
 * Word list for the current range.
 * Each entry: [englishLemma, japaneseMeanings, stateString | undefined]
 * @type {Array<[string, string, string|undefined]>}
 */
let wordList = [];

/** Fast lookup: lemma → index in wordList */
let lemmaIndexMap = new Map();

/** Active Draggabilly instances */
let activeDraggies = [];

/** Current classification mode: "known" | "unlearned" | "learning" */
let classificationMode;

let quizQuestionIndex = 0;
let quizScore = 0;
/** @type {Choice[][]} */
let quizProblems = [];
let quizLength = 20;

/** @type {ReturnType<typeof setInterval> | null} */
let speedTimerId = null;
let speedSecondsLeft = 10;
/** Time limit per question (seconds) */
const SPEED_LIMIT_SECONDS = 10;

/** @type {SpeechSynthesisVoice[]} */
let englishVoices = [];

/** @type {AudioContext | null} */
let audioContext = null;
const audioBufferCache = {};

const carousel = new Carousel(document.getElementById("main"), {
  interval: false,
  touch: false,
});

const modalNode = document.getElementById("modal");
const modal = new Modal(modalNode);

// ---------------------------------------------------------------------------
// Config & theme
// ---------------------------------------------------------------------------

function loadConfig() {
  const darkMode = localStorage.getItem("darkMode");
  // Support both legacy "1"/"0" and modern "dark"/"light"
  if (darkMode === "1" || darkMode === "dark") {
    document.documentElement.setAttribute("data-bs-theme", "dark");
    localStorage.setItem("darkMode", "dark");
  } else if (darkMode === "0" || darkMode === "light") {
    document.documentElement.setAttribute("data-bs-theme", "light");
    localStorage.setItem("darkMode", "light");
  }

  if (localStorage.getItem("voice") !== "1") {
    document.getElementById("voiceOn").classList.add("d-none");
    document.getElementById("voiceOff").classList.remove("d-none");
  }
}

function toggleDarkMode() {
  const html = document.documentElement;
  const isDark = html.getAttribute("data-bs-theme") === "dark";
  const next = isDark ? "light" : "dark";
  html.setAttribute("data-bs-theme", next);
  localStorage.setItem("darkMode", next);
}

function toggleVoice() {
  speechSynthesis.cancel();
  if (localStorage.getItem("voice") === "1") {
    localStorage.setItem("voice", "0");
    document.getElementById("voiceOn").classList.add("d-none");
    document.getElementById("voiceOff").classList.remove("d-none");
  } else {
    localStorage.setItem("voice", "1");
    document.getElementById("voiceOn").classList.remove("d-none");
    document.getElementById("voiceOff").classList.add("d-none");
  }
}

// ---------------------------------------------------------------------------
// Audio helpers
// ---------------------------------------------------------------------------

function createAudioContext() {
  if (globalThis.AudioContext) {
    return new globalThis.AudioContext();
  }
  console.error("Web Audio API is not supported in this browser");
  return null;
}

function unlockAudio() {
  if (audioContext) {
    audioContext.resume();
  } else {
    audioContext = createAudioContext();
    loadAudio("correct", "/vocabee/mp3/correct3.mp3");
    loadAudio("incorrect", "/vocabee/mp3/incorrect1.mp3");
  }
  document.removeEventListener("click", unlockAudio);
  document.removeEventListener("keydown", unlockAudio);
}

async function loadAudio(name, url) {
  if (!audioContext) return;
  if (audioBufferCache[name]) return audioBufferCache[name];

  try {
    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
    audioBufferCache[name] = audioBuffer;
    return audioBuffer;
  } catch (error) {
    console.error(`Loading audio ${name} error:`, error);
    throw error;
  }
}

function playAudio(name, volume = 1) {
  if (!audioContext) return;
  const audioBuffer = audioBufferCache[name];
  if (!audioBuffer) {
    console.error(`Audio ${name} is not found in cache`);
    return;
  }

  const source = audioContext.createBufferSource();
  source.buffer = audioBuffer;
  const gain = audioContext.createGain();
  gain.gain.value = volume;
  gain.connect(audioContext.destination);
  source.connect(gain);
  source.start();
}

// ---------------------------------------------------------------------------
// Speech synthesis
// ---------------------------------------------------------------------------

function loadVoices() {
  const jokeVoices = [
    "com.apple.speech.synthesis.voice.Bahh",
    "com.apple.speech.synthesis.voice.Albert",
    "com.apple.speech.synthesis.voice.Hysterical",
    "com.apple.speech.synthesis.voice.Organ",
    "com.apple.speech.synthesis.voice.Cellos",
    "com.apple.speech.synthesis.voice.Zarvox",
    "com.apple.speech.synthesis.voice.Bells",
    "com.apple.speech.synthesis.voice.Trinoids",
    "com.apple.speech.synthesis.voice.Boing",
    "com.apple.speech.synthesis.voice.Whisper",
    "com.apple.speech.synthesis.voice.Deranged",
    "com.apple.speech.synthesis.voice.GoodNews",
    "com.apple.speech.synthesis.voice.BadNews",
    "com.apple.speech.synthesis.voice.Bubbles",
  ];

  const voicesReady = new Promise((resolve) => {
    let voices = speechSynthesis.getVoices();
    if (voices.length !== 0) {
      resolve(voices);
      return;
    }

    let supported = false;
    speechSynthesis.addEventListener("voiceschanged", () => {
      supported = true;
      resolve(speechSynthesis.getVoices());
    });

    setTimeout(() => {
      if (!supported) {
        document.getElementById("noTTS").classList.remove("d-none");
      }
    }, 1000);
  });

  voicesReady.then((voices) => {
    englishVoices = voices
      .filter((v) => v.lang === "en-US")
      .filter((v) => !jokeVoices.includes(v.voiceURI));
  });
}

/**
 * Speak the given English text, repeated n times.
 * @param {string} text
 * @param {number} times
 */
function speakEnglish(text, times = 1) {
  speechSynthesis.cancel();
  const utteranceText = new Array(times).fill(`${text}.`).join(" ");
  const utterance = new globalThis.SpeechSynthesisUtterance(utteranceText);
  if (englishVoices.length > 0) {
    utterance.voice =
      englishVoices[Math.floor(Math.random() * englishVoices.length)];
  }
  utterance.lang = "en-US";
  speechSynthesis.speak(utterance);
}

// ---------------------------------------------------------------------------
// IndexedDB helpers
// ---------------------------------------------------------------------------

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
        const store = db.createObjectStore("words", { keyPath: "lemma" });
        store.createIndex("level", "level", { unique: false });
      }
    };
  });
}

function getWordsByLevel(db, level) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("words", "readonly");
    const request = transaction
      .objectStore("words")
      .index("level")
      .getAll(level);

    let result = [];
    request.onsuccess = (event) => {
      result = event.target.result;
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = (event) => reject(event);
  });
}

function getWordState(db, lemma) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("words", "readonly");
    const request = transaction.objectStore("words").get(lemma);

    let state;
    request.onsuccess = (event) => {
      const record = event.target.result;
      state = record ? record.state : undefined;
    };
    transaction.oncomplete = () => resolve(state);
    transaction.onerror = (event) => reject(event);
  });
}

function putWordState(db, lemma, state, callback) {
  const data = { lemma, level: currentLevel, state };
  const request = db
    .transaction("words", "readwrite")
    .objectStore("words")
    .put(data);

  request.onsuccess = (event) => {
    if (callback) callback(event);
  };
  request.onerror = () => console.error("Failed to put word state");
}

/**
 * Append a mark ("o" or "x") to the existing state string.
 * @param {string} lemma
 * @param {"o"|"x"} mark
 */
async function appendWordMark(lemma, mark) {
  const db = await openDatabase();
  const existing = await getWordState(db, lemma);
  const newState = existing ? existing + mark : mark;
  putWordState(db, lemma, newState);
}

/**
 * Update the index entry (known count) for the current level.
 * @param {Function} [callback]
 */
async function saveLevelIndex(callback) {
  const db = await openDatabase();
  let knownCount = 0;
  for (const entry of wordList) {
    if (entry[2] && entry[2].slice(-1) === "o") {
      knownCount += 1;
    }
  }
  const data = { level: currentLevel, known: knownCount };
  const request = db
    .transaction("index", "readwrite")
    .objectStore("index")
    .put(data);

  request.onsuccess = (event) => {
    if (callback) callback(event);
  };
  request.onerror = () => console.error("Failed to put index");
}

// ---------------------------------------------------------------------------
// Plan / progress UI
// ---------------------------------------------------------------------------

/**
 * Number of words that belong to a given level key.
 * @param {number} level
 */
function getPlanSize(level) {
  if (level <= 1800) return 200;
  if (level <= 2600) return 400;
  return 1000;
}

function setCounterButton(id, value) {
  const counter = document.getElementById(id);
  counter.textContent = value;
  const button = counter.parentNode;
  if (value === 0) {
    button.setAttribute("disabled", "true");
  } else {
    button.removeAttribute("disabled");
  }
}

function updateLearningQuizButton() {
  const button = document.getElementById("test2learning");
  const learningCount = document.getElementById("learning").textContent;
  if (learningCount === "0") {
    button.setAttribute("disabled", "true");
  } else {
    button.removeAttribute("disabled");
  }
}

/**
 * @param {[number, number]} planState  [unlearned, known]
 */
function loadPlanCounters(planState) {
  const [unlearned, known] = planState;
  const learning = getPlanSize(currentLevel) - known - unlearned;
  setCounterButton("known", known);
  setCounterButton("unlearned", unlearned);
  setCounterButton("learning", learning);
  updateLearningQuizButton();
}

/**
 * @param {Array<[number, number]>} segmentStates  per-segment [unlearned, known]
 */
function loadProgressBars(segmentStates) {
  const levelFrom = Number(document.getElementById("levelFrom").textContent);
  const rows = document.getElementById("seqTest").querySelectorAll("tr");
  const segmentSize = wordList.length / 10;

  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].getElementsByTagName("td");
    const label = cells[0];
    const rangeStart = levelFrom + segmentSize * i;
    const rangeEnd = levelFrom + segmentSize * (i + 1) - 1;
    const rangeText = `${rangeStart}-${rangeEnd}`;
    label.textContent = rangeText;

    const progress = cells[1].querySelector("progress");
    const [, known] = segmentStates[i];
    const rate = Math.ceil((known / segmentSize) * 100);

    progress.max = segmentSize;
    progress.value = known;
    progress.title = rate + "%";
    progress.dataset.range = rangeText;
  }
}

function animateCounter(id, count) {
  const counter = document.getElementById(id);
  counter.textContent = count;
  const button = counter.parentNode;
  button.classList.add("animate__animated", "animate__flipInY");
  button.removeAttribute("disabled");
}

/**
 * Apply deltas to the three counters.
 * @param {number} knownDelta
 * @param {number} unlearnedDelta
 * @param {number} learningDelta
 */
function applyCounterDeltas(knownDelta, unlearnedDelta, learningDelta) {
  const prevKnown = parseInt(document.getElementById("known").textContent, 10);
  const prevUnlearned = parseInt(
    document.getElementById("unlearned").textContent,
    10,
  );
  const prevLearning = parseInt(
    document.getElementById("learning").textContent,
    10,
  );

  animateCounter("known", prevKnown + knownDelta);
  animateCounter("unlearned", prevUnlearned + unlearnedDelta);
  animateCounter("learning", prevLearning + learningDelta);
}

/**
 * Update progress bars after classification.
 * @param {number[]} lemmaIndices
 * @param {number} knownDelta  +1 or -1
 * @returns {number} total change applied
 */
function updateProgressBars(lemmaIndices, knownDelta) {
  const changes = {};
  for (const index of lemmaIndices) {
    const segment = Math.floor(index / (wordList.length / 10));
    changes[segment] = (changes[segment] || 0) + knownDelta;
  }

  let total = 0;
  for (const [segmentKey, delta] of Object.entries(changes)) {
    const segment = parseInt(segmentKey, 10);
    const progress = progressBars[segment];
    const newValue = parseInt(progress.value, 10) + delta;
    const maxValue = parseInt(progress.max, 10);
    progress.value = newValue;
    progress.title = Math.ceil((newValue / maxValue) * 100) + "%";
    progress.classList.add("animate__animated", "animate__bounceInLeft");
    total += delta;
  }
  return total;
}

function updateSingleProgressBar(lemmaIndex, knownDelta) {
  const segment = Math.floor(lemmaIndex / (wordList.length / 10));
  const progress = progressBars[segment];
  const newValue = parseInt(progress.value, 10) + knownDelta;
  const maxValue = parseInt(progress.max, 10);
  progress.value = newValue;
  progress.title = Math.ceil((newValue / maxValue) * 100) + "%";
  progress.classList.add("animate__animated", "animate__bounceInLeft");
}

// ---------------------------------------------------------------------------
// Word list loading & state helpers
// ---------------------------------------------------------------------------

function rebuildLemmaIndexMap() {
  lemmaIndexMap = new Map();
  wordList.forEach((entry, index) => {
    lemmaIndexMap.set(entry[0], index);
  });
}

/**
 * Load CSV + existing states for the given level.
 * @param {number} level
 * @param {Function} onReady
 */
async function loadWordList(level, onReady) {
  const db = await openDatabase();
  const storedWords = await getWordsByLevel(db, level);
  const stateByLemma = {};
  for (const word of storedWords) {
    stateByLemma[word.lemma] = word.state;
  }

  wordList = [];
  const response = await fetch("/vocabee/data/" + level + ".csv");
  const text = await response.text();

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [en, ja] = line.split(",");
    wordList.push([en, ja, stateByLemma[en]]);
  }

  rebuildLemmaIndexMap();
  onReady();
}

/**
 * Update in-memory state by appending a mark.
 * @param {number} index
 * @param {"o"|"x"} mark
 */
function appendInMemoryMark(index, mark) {
  const prev = wordList[index][2];
  wordList[index][2] = prev ? prev + mark : mark;
}

/**
 * Count unlearned / known for the whole plan and per segment.
 * @returns {[[number, number], Array<[number, number]>]}
 */
function countStates() {
  const plan = [0, 0]; // [unlearned, known]
  const segments = Array.from({ length: 10 }, () => [0, 0]);

  wordList.forEach((entry, index) => {
    const state = entry[2];
    const segment = Math.floor(index / (wordList.length / 10));

    if (!state) {
      plan[0] += 1;
      segments[segment][0] += 1;
    } else if (state.slice(-1) === "o") {
      plan[1] += 1;
      segments[segment][1] += 1;
    }
  });

  return [plan, segments];
}

// ---------------------------------------------------------------------------
// Classification (drag & drop) – formerly "test1"
// ---------------------------------------------------------------------------

/**
 * Persist words currently placed in a drop zone and update in-memory state.
 * @param {string} zoneId  "test1known" | "test1learning"
 * @param {"o"|"x"} mark
 * @returns {number[]} indices of the affected lemmas
 */
function persistZoneWords(zoneId, mark) {
  const zone = document.getElementById(zoneId);
  const items = [...zone.lastElementChild.children];
  const lemmas = items.map((el) => el.textContent);
  const indices = lemmas.map((lemma) => lemmaIndexMap.get(lemma));

  lemmas.forEach(async (lemma, i) => {
    appendInMemoryMark(indices[i], mark);
    await appendWordMark(lemma, mark);
  });

  return indices;
}

function persistClassificationResults() {
  const knownIndices = persistZoneWords("test1known", "o");
  const learningIndices = persistZoneWords("test1learning", "x");
  updateProgressBars(knownIndices, 1);
  return [knownIndices.length, learningIndices.length];
}

function applyKnownClassification() {
  persistZoneWords("test1known", "o");
  const learningIndices = persistZoneWords("test1learning", "x");
  const knownDelta = updateProgressBars(learningIndices, -1);
  applyCounterDeltas(knownDelta, 0, -knownDelta);
}

function applyLearningClassification() {
  const knownIndices = persistZoneWords("test1known", "o");
  persistZoneWords("test1learning", "x");
  const knownDelta = updateProgressBars(knownIndices, 1);
  applyCounterDeltas(knownDelta, 0, -knownDelta);
}

async function finishClassification() {
  switch (classificationMode) {
    case "known":
      applyKnownClassification();
      break;
    case "unlearned": {
      const [knownCount, learningCount] = persistClassificationResults();
      applyCounterDeltas(
        knownCount,
        -(knownCount + learningCount),
        learningCount,
      );
      break;
    }
    case "learning":
      applyLearningClassification();
      break;
  }
  await saveLevelIndex();
  goToTop();
}

/**
 * Attach drag behavior to a word button.
 * @param {HTMLElement} element
 * @param {[string, string, string|undefined]} wordEntry
 * @param {boolean} [alreadyPlaced]
 */
function attachDragHandlers(element, wordEntry, alreadyPlaced = false) {
  const knownZone = document.getElementById("test1known");
  const learningZone = document.getElementById("test1learning");
  const dragZone = document.getElementById("dragZone");
  const draggie = new Draggabilly(element);

  if (!alreadyPlaced) {
    element.textContent = wordEntry[0];
    element.classList.add("btn-lg");
  }

  draggie.on("staticClick", () => {
    const meanings = wordEntry[1].split("|").join(", ");
    document.getElementById("meaning").textContent = meanings;
    document.getElementById("modal-title").textContent = wordEntry[0];
    modal.show();
  });

  draggie.on("dragStart", () => {
    const rect1 = element.getBoundingClientRect();
    document.body.appendChild(element);
    const rect2 = element.getBoundingClientRect();
    draggie.setPosition(rect1.left - rect2.left, rect1.top - rect2.top);
  });

  draggie.on("dragEnd", () => {
    element.removeAttribute("style");
    element.classList.remove("btn-lg");

    if (draggie.position.y < 0) {
      const container = knownZone.lastElementChild;
      container.insertBefore(element, container.firstElementChild);
    } else {
      const container = learningZone.lastElementChild;
      container.insertBefore(element, container.firstElementChild);
    }

    activeDraggies = activeDraggies.filter((d) => d !== draggie);
    draggie.destroy();
    // Re-attach so the word can still be clicked / re-dragged
    attachDragHandlers(element, wordEntry, true);

    if (dragZone.children.length === 0) {
      document.getElementById("test1moveTop").classList.remove("d-none");
    }
  });

  activeDraggies.push(draggie);
}

function getWordsWithMark(mark) {
  const result = [];
  for (const entry of wordList) {
    if (entry[2] && entry[2].slice(-1) === mark) {
      result.push(entry);
      if (result.length >= MAX_QUIZ_LENGTH) break;
    }
  }
  return result;
}

function getUnlearnedWords() {
  const result = [];
  for (const entry of wordList) {
    if (!entry[2]) {
      result.push(entry);
      if (result.length >= MAX_QUIZ_LENGTH) break;
    }
  }
  return result;
}

function setupClassificationProblems(mode, mark) {
  classificationMode = mode;
  const problems = getWordsWithMark(mark);
  const dragZone = document.getElementById("dragZone");
  const unused = document.getElementById("test1noneed");

  [...dragZone.children].forEach((el, i) => {
    if (i >= problems.length) {
      unused.appendChild(el);
    } else {
      attachDragHandlers(el, problems[i]);
    }
  });
}

function setupUnlearnedProblems() {
  classificationMode = "unlearned";
  const problems = getUnlearnedWords();
  const dragZone = document.getElementById("dragZone");
  const unused = document.getElementById("test1noneed");

  [...dragZone.children].forEach((el, i) => {
    if (i >= problems.length) {
      unused.appendChild(el);
    } else {
      attachDragHandlers(el, problems[i]);
    }
  });
}

function resetClassificationUI() {
  document.getElementById("test1moveTop").classList.add("d-none");

  const dragZone = document.getElementById("dragZone");
  const knownZone = document.getElementById("test1known");
  const learningZone = document.getElementById("test1learning");
  const unused = document.getElementById("test1noneed");

  const moved = [
    ...knownZone.lastElementChild.children,
    ...learningZone.lastElementChild.children,
    ...unused.children,
  ];
  moved.forEach((el) => dragZone.appendChild(el));
  carousel.to(1);
}

function startClassification(type) {
  resetClassificationUI();
  switch (type) {
    case "known":
      setupClassificationProblems("known", "o");
      break;
    case "unlearned":
      setupUnlearnedProblems();
      break;
    case "learning":
      setupClassificationProblems("learning", "x");
      break;
  }
}

function goToTop() {
  stopSpeedTimer();
  renderDailyCard();
  carousel.to(0);
  activeDraggies.forEach((d) => d.destroy());
  activeDraggies = [];
}

// ---------------------------------------------------------------------------
// Multiple-choice quiz – formerly "test2"
// ---------------------------------------------------------------------------

class Choice {
  /**
   * @param {string} en
   * @param {string} jaDisplay   Comma-joined meanings for display
   * @param {string[]} jaParts   Individual meaning parts
   * @param {boolean} isAnswer
   */
  constructor(en, jaDisplay, jaParts, isAnswer) {
    this.en = en;
    this.ja = jaDisplay;
    this.desc = jaParts;
    this.isAnswer = isAnswer;
  }
}

function getRandomInt(max) {
  return Math.floor(Math.random() * max);
}

function shuffle(array) {
  const arr = array.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function createChoice(entry, isAnswer) {
  const parts = entry[1].split("|");
  const shuffled = shuffle(parts);
  const display = shuffled.slice(0, 3).join(", ");
  return new Choice(entry[0], display, parts, isAnswer);
}

function generateDistractors(answerEntry) {
  const choices = [createChoice(answerEntry, true)];

  while (choices.length < 4) {
    const candidate = wordList[getRandomInt(wordList.length)];
    if (candidate[0] === answerEntry[0]) continue;

    const choice = createChoice(candidate, false);
    // Avoid identical meaning sets
    const alreadyHas = choices.some((c) =>
      c.desc.some((d) => choice.desc.includes(d))
    );
    if (!alreadyHas) {
      choices.push(choice);
    }
  }
  return choices;
}

/**
 * Select which words become quiz answers.
 * @param {"all"|"learning"|"seq"} type
 * @param {HTMLProgressElement} [progressEl]
 */
function selectQuizAnswers(type, progressEl) {
  const pool = wordList.slice();

  switch (type) {
    case "all":
      return shuffle(pool).slice(0, MAX_QUIZ_LENGTH);

    case "learning": {
      const learning = pool.filter(
        (e) => e[2] && e[2].slice(-1) === "x",
      );
      return learning.length <= MAX_QUIZ_LENGTH
        ? learning
        : learning.slice(0, MAX_QUIZ_LENGTH);
    }

    default: {
      // Sequential range from a progress bar
      const range = progressEl.dataset.range;
      document.getElementById("currRange").textContent = range;
      const [from, to] = range.split("-").map(Number);
      const levelFrom = currentLevel - (to - from + 1) * 10;
      const start = from - levelFrom - 1;
      const end = to - levelFrom;
      const slice = pool.slice(start, end);
      return shuffle(slice).slice(0, MAX_QUIZ_LENGTH);
    }
  }
}

function buildQuizProblems(type, progressEl) {
  const answers = selectQuizAnswers(type, progressEl);
  quizLength = answers.length;
  return answers.map((answer) => generateDistractors(answer));
}

function getResultRows() {
  const rows1 = [
    ...document.getElementById("test2table1").getElementsByTagName("tr"),
  ];
  const rows2 = [
    ...document.getElementById("test2table2").getElementsByTagName("tr"),
  ];
  return rows1.concat(rows2);
}

function setResultRow(index, choices) {
  const row = getResultRows()[index - 1];
  const cells = row.children;
  cells[0].firstChild.textContent = "🔊";
  cells[1].textContent = choices[0].en;
  cells[2].textContent = choices[0].desc.join(", ");
}

function clearResultRows() {
  for (const row of getResultRows()) {
    const cells = row.children;
    cells[0].firstChild.textContent = "";
    cells[1].textContent = "";
    cells[2].textContent = "";
  }
}

/**
 * @param {boolean} englishToJapanese
 * @param {HTMLElement[]} buttons
 * @param {Choice[]} choices
 */
function setQuizButtons(englishToJapanese, buttons, choices) {
  if (englishToJapanese) {
    document.getElementById("test2lemma").textContent = choices[0].en;
    speakEnglish(choices[0].en, 3);
  } else {
    const ja = choices[0].ja.replace(/［[^［]*］/g, "");
    document.getElementById("test2lemma").textContent = ja;
  }

  const shuffled = shuffle(choices);
  shuffled.forEach((choice, i) => {
    buttons[i].classList.remove("text-danger");
    // Remember which choice this button shows; the display order is
    // shuffled, so the button position does not index into `choices`.
    buttons[i].dataset.choiceIndex = String(choices.indexOf(choice));
    if (englishToJapanese) {
      buttons[i].textContent = choice.ja.replace(/［[^［]*］/g, "");
    } else {
      buttons[i].textContent = choice.en;
    }
    if (choice.isAnswer) {
      buttons[i].setAttribute("data-answer", "true");
    } else {
      buttons[i].removeAttribute("data-answer");
    }
  });
}

function stopSpeedTimer() {
  if (speedTimerId !== null) {
    clearInterval(speedTimerId);
    speedTimerId = null;
  }
}

function updateSpeedTimerDisplay() {
  const el = document.getElementById("speedTimer");
  const bar = document.getElementById("speedTimerBar");
  if (el) el.textContent = String(speedSecondsLeft);
  if (bar) {
    const pct = Math.max(0, (speedSecondsLeft / SPEED_LIMIT_SECONDS) * 100);
    bar.style.width = pct + "%";
    bar.classList.remove("bg-danger", "bg-warning", "bg-success");
    if (el) el.classList.remove("text-danger", "text-warning", "text-success");
    if (speedSecondsLeft <= 3) {
      bar.classList.add("bg-danger");
      if (el) el.classList.add("text-danger");
    } else if (speedSecondsLeft <= 5) {
      bar.classList.add("bg-warning");
      if (el) el.classList.add("text-warning");
    } else {
      bar.classList.add("bg-success");
      if (el) el.classList.add("text-success");
    }
  }
}

function startSpeedTimer() {
  stopSpeedTimer();
  speedSecondsLeft = SPEED_LIMIT_SECONDS;
  updateSpeedTimerDisplay();

  speedTimerId = setInterval(() => {
    speedSecondsLeft -= 1;
    updateSpeedTimerDisplay();
    if (speedSecondsLeft <= 0) {
      stopSpeedTimer();
      handleSpeedTimeout();
    }
  }, 1000);
}

/**
 * Time ran out → treat as incorrect and advance.
 */
async function handleSpeedTimeout() {
  const buttons = [...document.getElementById("choices").children];
  buttons.forEach((b) => {
    b.disabled = true;
  });

  speechSynthesis.cancel();
  playAudio("incorrect", 0.3);

  const choices = quizProblems[quizQuestionIndex - 1];
  const answer = choices.find((c) => c.isAnswer);
  getResultRows()[quizQuestionIndex - 1].classList.add("table-danger");

  buttons.forEach((btn) => {
    if (!btn.dataset.answer) {
      btn.classList.add("text-danger");
    }
  });

  await recordQuizAnswer(answer.en, false);

  setTimeout(async () => {
    buttons.forEach((b) => {
      b.disabled = false;
    });
    await advanceQuizAfterAnswer(false);
  }, 400);
}

/**
 * Shared advance logic after a correct choice or timeout.
 * @param {boolean} isCorrect
 */
async function advanceQuizAfterAnswer(isCorrect) {
  quizQuestionIndex += 1;
  if (isCorrect) {
    quizScore += 1;
  }

  const buttons = [...document.getElementById("choices").children];
  const englishToJapanese = document.getElementById("testType1").checked;

  if (quizQuestionIndex > quizLength) {
    stopSpeedTimer();
    document.getElementById("score").textContent = quizScore;
    document.getElementById("testLength").textContent = quizLength;
    carousel.to(3);
    return;
  }

  const next = quizProblems[quizQuestionIndex - 1];
  setResultRow(quizQuestionIndex, next);
  setQuizButtons(englishToJapanese, buttons, next);
  startSpeedTimer();
}

/**
 * Start a timed quiz (always 10s per question).
 * @param {"all"|"learning"|"seq"} type
 * @param {HTMLProgressElement} [progressEl]
 */
function startQuiz(type, progressEl) {
  stopSpeedTimer();

  const rows = getResultRows();
  rows.forEach((row) => row.classList.remove("table-danger"));

  quizProblems = buildQuizProblems(type, progressEl);
  if (quizProblems.length === 0) return;

  quizQuestionIndex = 1;
  quizScore = 0;

  const buttons = [...document.getElementById("choices").children];
  buttons.forEach((b) => {
    b.disabled = false;
  });
  const englishToJapanese = document.getElementById("testType1").checked;

  clearResultRows();
  setResultRow(quizQuestionIndex, quizProblems[0]);
  setQuizButtons(englishToJapanese, buttons, quizProblems[0]);

  const voiceBtn = document.getElementById("test2voice");
  if (englishToJapanese) {
    voiceBtn.classList.remove("d-none");
  } else {
    voiceBtn.classList.add("d-none");
  }

  startSpeedTimer();
  carousel.to(2);
  // Ensure word + choices are in view (no hidden-by-scroll start)
  requestAnimationFrame(() => {
    const panel = document.getElementById("test2panel");
    if (panel) {
      panel.scrollIntoView({ behavior: "instant", block: "start" });
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  });
}

function isCurrentAnswerCorrect() {
  const buttons = [...document.getElementById("choices").children];
  return buttons.every((b) => !b.classList.contains("text-danger"));
}

/**
 * Persist the result of one quiz answer and update counters / progress.
 * @param {string} lemma
 * @param {boolean} isCorrect
 */
async function recordQuizAnswer(lemma, isCorrect) {
  const index = lemmaIndexMap.get(lemma);
  let state = wordList[index][2];
  let knownDelta = 0;
  let unlearnedDelta = 0;
  let learningDelta = 0;

  if (isCorrect) {
    appendInMemoryMark(index, "o");
    if (!state) {
      unlearnedDelta = -1;
      knownDelta = 1;
      updateSingleProgressBar(index, 1);
    } else if (state.slice(-1) === "x") {
      learningDelta = -1;
      knownDelta = 1;
      updateSingleProgressBar(index, 1);
    }
  } else {
    appendInMemoryMark(index, "x");
    if (!state) {
      unlearnedDelta = -1;
      learningDelta = 1;
    } else if (state.slice(-1) === "o") {
      knownDelta = -1;
      learningDelta = 1;
      updateSingleProgressBar(index, -1);
    }
  }

  const db = await openDatabase();
  const newState = state
    ? state + (isCorrect ? "o" : "x")
    : (isCorrect ? "o" : "x");
  putWordState(db, lemma, newState);
  applyCounterDeltas(knownDelta, unlearnedDelta, learningDelta);
  appendAnswerLog(isCorrect, lemma, state ? state.slice(-1) : "u");
}

async function onQuizChoiceClick(event) {
  if (event.target.disabled) return;

  const buttons = [...document.getElementById("choices").children];
  const choices = quizProblems[quizQuestionIndex - 1];

  if (event.target.dataset.answer) {
    stopSpeedTimer();
    buttons.forEach((b) => {
      b.disabled = true;
    });

    const isCorrect = isCurrentAnswerCorrect();
    playAudio("correct", 0.3);

    const answer = choices.find((c) => c.isAnswer);
    event.target.textContent = "⭕ " + answer.ja;
    await recordQuizAnswer(answer.en, isCorrect);

    setTimeout(async () => {
      buttons.forEach((b) => {
        b.disabled = false;
      });
      await advanceQuizAfterAnswer(isCorrect);
    }, 300);
  } else {
    speechSynthesis.cancel();
    playAudio("incorrect", 0.3);
    const choice = choices[Number(event.target.dataset.choiceIndex)];
    if (choice) {
      event.target.textContent = choice.en + ": " + choice.ja;
    }
    event.target.classList.add("text-danger");
    getResultRows()[quizQuestionIndex - 1].classList.add("table-danger");
  }
}

async function finishQuiz() {
  stopSpeedTimer();
  await saveLevelIndex();
  goToTop();
}

// ---------------------------------------------------------------------------
// Daily card (experimental): today's quiz record as a 1200x630 image.
// One cell per quiz question (first-try correct = green), filled
// column by column so the grass grows to the right like GitHub's.
// History starts with this version; past answers have no dates stored.
// ---------------------------------------------------------------------------

const ANSWER_LOG_KEY = "vocabeeAnswerLog";
// Keep 25x the 200 grass cells so even a 1000-question day (plus its
// history) fits without truncating today's stats.
const ANSWER_LOG_MAX = 5000;
const CARD_WIDTH = 1200; // X (Twitter) card size
const CARD_HEIGHT = 630;
const GRASS_ROWS = 10;
const GRASS_COLS = 20;
const GRASS_CELLS = GRASS_ROWS * GRASS_COLS; // 200 recent questions

/** Local date key "YYYY-MM-DD" (the player's calendar day). */
function dateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${
    pad(date.getDate())
  }`;
}

/**
 * Answer log entries, oldest first:
 *   d: date key, c: 1 = first-try correct / 0 = miss,
 *   l: lemma, p: previous mark before this answer
 *      ("u" unlearned / "x" learning / "o" known).
 * Older entries may lack l/p; they count as first-time, no transition.
 * @returns {Array<{d: string, c: number, l?: string, p?: string}>}
 */
function loadAnswerLog() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ANSWER_LOG_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e) =>
      e && typeof e.d === "string" && (e.c === 0 || e.c === 1)
    );
  } catch {
    return [];
  }
}

function appendAnswerLog(isCorrect, lemma, prevMark) {
  const log = loadAnswerLog();
  log.push({
    d: dateKey(),
    c: isCorrect ? 1 : 0,
    l: lemma,
    p: prevMark,
  });
  try {
    localStorage.setItem(
      ANSWER_LOG_KEY,
      JSON.stringify(log.slice(-ANSWER_LOG_MAX)),
    );
  } catch {
    // Storage unavailable (e.g. private mode); the card just stays stale.
  }
  renderDailyCard();
}

/**
 * Mark each entry as a same-day repeat (same lemma already answered
 * that day) or a first attempt of the day.
 */
function markRepeats(log) {
  const seen = new Set();
  return log.map((entry) => {
    if (!entry.l) return { ...entry, repeat: false };
    const id = `${entry.d} ${entry.l}`;
    const repeat = seen.has(id);
    seen.add(id);
    return { ...entry, repeat };
  });
}

function dailyStats(log, key) {
  let answered = 0;
  let correct = 0;
  let first = 0;
  let repeat = 0;
  let up = 0; // became known: correct from unlearned/learning
  let down = 0; // dropped from known: miss from known
  for (const entry of markRepeats(log)) {
    if (entry.d !== key) continue;
    answered += 1;
    correct += entry.c;
    if (entry.repeat) repeat += 1;
    else first += 1;
    if (entry.c && (entry.p === "u" || entry.p === "x")) up += 1;
    if (!entry.c && entry.p === "o") down += 1;
  }
  return { answered, correct, first, repeat, up, down };
}

/**
 * Consecutive days with at least one answer, ending today. If today
 * has no answers yet, the streak through yesterday still counts
 * (it only breaks once a whole day is missed).
 */
function streakDays(log, today = new Date()) {
  const days = new Set(log.map((e) => e.d));
  const cursor = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  if (!days.has(dateKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (days.has(dateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

let dailyCardDataUrl = "";
let dailyCardStats = {
  answered: 0,
  correct: 0,
  rate: null,
  first: 0,
  repeat: 0,
  up: 0,
  down: 0,
  streak: 0,
};

function drawDailyCard() {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  const font = (weight, size) =>
    `${weight} ${size}px system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif`;
  // White-based palette (GitHub light contribution colors).
  const ink = "#1f2328";
  const muted = "#656d76";
  const green = "#1a7f37";
  // Grass colors from GitHub's contribution palette and the matching
  // Primer blue/red scales, picked at different lightness steps so
  // they stay distinguishable with red-green color vision deficiency:
  // first = contribution green level 3, repeat = blue, miss = pale red.
  const grassGreen = "#30a14e";
  const grassBlue = "#54aeff";
  const grassRed = "#ff8182";
  const grassEmpty = "#ebedf0";
  // Before today: same hues at 35% so today stands out without outlines.
  const grassGreenPale = "rgba(48, 161, 78, 0.35)";
  const grassBluePale = "rgba(84, 174, 255, 0.35)";
  const grassRedPale = "rgba(255, 129, 130, 0.35)";
  // Darker variants for breakdown value text (readability on white).
  const textBlue = "#2f6db3";

  const bg = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  bg.addColorStop(0, "#ffffff");
  bg.addColorStop(1, "#eef7ee");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  // Border so the white card keeps its edge on a white timeline.
  ctx.strokeStyle = "#d0d7de";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, CARD_WIDTH - 2, CARD_HEIGHT - 2);

  // Header: big title left; date and level pill stacked on the right.
  // Only "Voca" is green, to keep the card from going green-heavy.
  ctx.textBaseline = "alphabetic";
  ctx.font = font(700, 76);
  ctx.fillStyle = ink;
  ctx.fillText("英単語", 56, 116);
  const titleX = 56 + ctx.measureText("英単語 ").width;
  ctx.fillStyle = green;
  ctx.fillText("Voca", titleX, 116);
  ctx.fillStyle = ink;
  ctx.fillText("bee", titleX + ctx.measureText("Voca").width, 116);

  const now = new Date();
  const log = loadAnswerLog();
  const weekday = "日月火水木金土"[now.getDay()];
  const dateLabel = `${now.getFullYear()}年${
    now.getMonth() + 1
  }月${now.getDate()}日\u2009(${weekday})`;
  ctx.font = font(600, 36);
  ctx.fillStyle = ink;
  ctx.fillText(
    dateLabel,
    CARD_WIDTH - 56 - ctx.measureText(dateLabel).width,
    78,
  );

  const levelFrom = document.getElementById("levelFrom").textContent;
  const levelTo = document.getElementById("levelTo").textContent;
  const levelText = document.getElementById("levelText").textContent;
  const pillText = `${levelFrom}-${levelTo}・${levelText}水準`;
  ctx.font = font(600, 28);
  const pillWidth = ctx.measureText(pillText).width + 44;
  ctx.fillStyle = "rgba(48, 161, 78, 0.12)";
  roundRectPath(ctx, CARD_WIDTH - 56 - pillWidth, 96, pillWidth, 50, 25);
  ctx.fill();
  ctx.fillStyle = green;
  ctx.fillText(pillText, CARD_WIDTH - 56 - pillWidth + 22, 131);

  const streak = streakDays(log, now);

  ctx.fillStyle = "rgba(31, 35, 40, 0.12)";
  ctx.fillRect(56, 176, CARD_WIDTH - 112, 2);

  // Left: today's numbers.
  const today = dateKey(now);
  const { answered, correct, first, repeat, up, down } = dailyStats(
    log,
    today,
  );
  const rate = answered > 0 ? Math.round((correct / answered) * 100) : null;

  ctx.font = font(600, 30);
  ctx.fillStyle = muted;
  ctx.fillText("今日解いた", 56, 228);
  ctx.font = font(800, 118);
  ctx.fillStyle = ink;
  ctx.fillText(String(answered), 52, 344);

  const subStats = [
    ["正解", `${correct}`],
    ["正解率", rate === null ? "—" : `${rate}%`],
  ];
  subStats.forEach(([label, value], i) => {
    const x = 56 + i * 248;
    ctx.font = font(600, 28);
    ctx.fillStyle = muted;
    ctx.fillText(label, x, 408);
    ctx.font = font(800, 64);
    ctx.fillStyle = ink;
    ctx.fillText(value, x, 476);
  });

  // Breakdown: first attempts vs same-day repeats, and how many words
  // moved up into "known" or dropped out of it today.
  const breakdown = [
    ["新規", `${first}`, grassGreen],
    ["反復", `${repeat}`, textBlue],
    ["習得", `${up}`, ink],
    ["忘却", `${down}`, ink],
  ];
  if (answered === 0) {
    ctx.font = font(600, 30);
    ctx.fillStyle = green;
    ctx.fillText("四択テストで草を育てよう", 56, 544);
  } else {
    breakdown.forEach(([label, value, color], i) => {
      const x = 56 + i * 124;
      ctx.font = font(600, 24);
      ctx.fillStyle = muted;
      ctx.fillText(label, x, 524);
      ctx.font = font(800, 40);
      ctx.fillStyle = color;
      ctx.fillText(value, x, 568);
    });
  }

  // Right: grass of the most recent 200 questions. No legend here;
  // the breakdown on the left already explains the colors.
  // Cell 26px + gap 5px: width = 20*26 + 19*5 = 615, height = 10*26 + 9*5 = 305.
  const cell = 26;
  const gap = 5;
  const gridX = CARD_WIDTH - 56 - (GRASS_COLS * cell + (GRASS_COLS - 1) * gap);
  const gridY = 228;
  ctx.font = font(600, 28);
  ctx.fillStyle = muted;
  ctx.fillText(`直近${GRASS_CELLS}問`, gridX, 212);
  if (streak > 0) {
    const badgeText = `${streak}日連続`;
    ctx.font = font(700, 24);
    const badgeW = ctx.measureText(badgeText).width + 28;
    const badgeX = CARD_WIDTH - 56 - badgeW;
    ctx.fillStyle = "rgba(48, 161, 78, 0.12)";
    roundRectPath(ctx, badgeX, 186, badgeW, 36, 18);
    ctx.fill();
    ctx.fillStyle = green;
    ctx.fillText(badgeText, badgeX + 14, 212);
  }

  const recent = markRepeats(log).slice(-GRASS_CELLS);
  for (let i = 0; i < GRASS_CELLS; i++) {
    const col = Math.floor(i / GRASS_ROWS);
    const row = i % GRASS_ROWS;
    const x = gridX + col * (cell + gap);
    const y = gridY + row * (cell + gap);
    const entry = recent[i];
    const isToday = entry && entry.d === today;
    ctx.fillStyle = !entry
      ? grassEmpty
      : !entry.c
      ? (isToday ? grassRed : grassRedPale)
      : entry.repeat
      ? (isToday ? grassBlue : grassBluePale)
      : (isToday ? grassGreen : grassGreenPale);
    roundRectPath(ctx, x, y, cell, cell, 5);
    ctx.fill();
  }

  ctx.font = font(500, 25);
  ctx.fillStyle = muted;
  const url = "marmooo.github.io/vocabee";
  ctx.fillText(url, CARD_WIDTH - 56 - ctx.measureText(url).width, 580);

  return {
    canvas,
    answered,
    correct,
    rate,
    first,
    repeat,
    up,
    down,
    streak,
    dateLabel,
  };
}

function renderDailyCard() {
  const img = document.getElementById("dailyCard");
  if (!img) return;
  const {
    canvas,
    answered,
    correct,
    rate,
    first,
    repeat,
    up,
    down,
    streak,
    dateLabel,
  } = drawDailyCard();
  dailyCardStats = { answered, correct, rate, first, repeat, up, down, streak };
  const streakEl = document.getElementById("streakText");
  if (streakEl) {
    streakEl.textContent = streak > 0
      ? `${streak}日連続${answered > 0 ? "" : "（今日まだ）"}`
      : "";
  }
  dailyCardDataUrl = canvas.toDataURL("image/png");
  img.src = dailyCardDataUrl;
  img.alt = `${dateLabel}の学習カード: 今日${answered}語、正解${correct}語` +
    (rate === null ? "" : `、正解率${rate}%`);
}

function saveDailyCard() {
  if (!dailyCardDataUrl) renderDailyCard();
  const a = document.createElement("a");
  a.href = dailyCardDataUrl;
  a.download = `vocabee-${dateKey()}.png`;
  a.click();
}

function dailyShareText() {
  const { answered, correct, rate, up, down, streak } = dailyCardStats;
  const rateText = rate === null ? "" : `・正解率${rate}%`;
  const net = up - down;
  const netText = net === 0 ? "" : `・知ってる${net > 0 ? "+" : ""}${net}`;
  const streakText = streak >= 3 ? `・${streak}日連続` : "";
  return `英単語 Vocabee で今日${answered}語解きました（正解${correct}語${rateText}${netText}${streakText}） #英単語Vocabee`;
}

async function shareDailyCard() {
  if (!dailyCardDataUrl) renderDailyCard();
  const url = "https://marmooo.github.io/vocabee/";
  const text = dailyShareText();
  // Prefer the native share sheet with the PNG attached (phones);
  // fall back to the X post screen (attach the saved PNG there).
  try {
    const blob = await (await fetch(dailyCardDataUrl)).blob();
    const file = new File([blob], `vocabee-${dateKey()}.png`, {
      type: "image/png",
    });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text, url });
      return;
    }
  } catch (error) {
    if (error && error.name === "AbortError") return;
  }
  window.open(
    `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${
      encodeURIComponent(url)
    }`,
    "_blank",
    "noopener",
  );
}

// ---------------------------------------------------------------------------
// Dictionary search helpers
// ---------------------------------------------------------------------------

function searchByGoogle(event) {
  event.preventDefault();
  const input = document.getElementById("cse-search-input-box-id");
  document.getElementById("searchResults").classList.remove("d-none");
  const element = google.search.cse.element.getElement("searchresults-only0");
  if (input.value === "") {
    element.clearAllResults();
  } else {
    element.execute(input.value);
  }
}

function openDictionarySearch(event) {
  const name = event.target.id.slice(6); // remove "search" prefix
  const lemma = document.getElementById("modal-title").textContent;

  const urls = {
    Google: `https://www.google.com/search?q=${lemma}+意味`,
    Eijiro: `https://eow.alc.co.jp/search?q=${lemma}`,
    Weblio1: `https://ejje.weblio.jp/content/${lemma}`,
    DBMxNet: `https://dbmx.net/dict/search_union.cgi?q=${lemma}`,
    Weblio2: `https://ejje.weblio.jp/sentence/content/${lemma}`,
    ReversoContext: `https://context.reverso.net/翻訳/英語-日本語/${lemma}`,
  };

  if (urls[name]) {
    globalThis.open(urls[name]);
  }
}

// ---------------------------------------------------------------------------
// Level label
// ---------------------------------------------------------------------------

function getLevelLabel(level) {
  if (level <= 200) return "小6";
  if (level <= 400) return "中1";
  if (level <= 600) return "中2";
  if (level <= 1000) return "中3";
  if (level <= 1200) return "高1";
  if (level <= 1600) return "高2";
  if (level <= 2200) return "高3";
  if (level <= 3000) return "大学生";
  if (level <= 5000) return "社会人";
  if (level <= 7000) return "海外中学";
  if (level <= 9000) return "海外高校";
  if (level <= 10000) return "海外大学";
  if (level <= 12000) return "英語専門職";
  if (level <= 15000) return "翻訳者";
  if (level <= 17000) return "英語の達人";
  if (level <= 18000) return "海外大学院";
  if (level <= 20000) return "英語探検家";
  if (level <= 22000) return "英語博士";
  if (level <= 25000) return "言語研究者";
  if (level <= 27000) return "英語画家";
  if (level <= 28000) return "英語音楽家";
  return "英語ist";
}

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

function parseProblemRange() {
  const query = new URLSearchParams(location.search);
  let from, to;

  if (query.has("q")) {
    [from, to] = query.get("q").split("-").map(Number);
    currentLevel = to;
  } else {
    from = 1;
    to = 200;
    currentLevel = 200;
  }

  document.getElementById("levelText").textContent = getLevelLabel(
    currentLevel,
  );
  document.getElementById("levelFrom").textContent = from;
  document.getElementById("levelTo").textContent = to;
  renderDailyCard();
  return [from, to];
}

function initFromIndexedDB() {
  parseProblemRange();
  loadWordList(currentLevel, () => {
    const [planState, segmentStates] = countStates();
    loadPlanCounters(planState);
    loadProgressBars(segmentStates);
  });
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

loadVoices();
loadConfig();
initFromIndexedDB();

document.getElementById("voice").onclick = toggleVoice;
document.getElementById("toggleDarkMode").onclick = toggleDarkMode;
document.getElementById("test1moveTop").onclick = finishClassification;
document.getElementById("searchByGoogle").onclick = searchByGoogle;
document.getElementById("cse-search-box-form-id").onsubmit = searchByGoogle;

[
  "searchGoogle",
  "searchEijiro",
  "searchWeblio1",
  "searchWeblio2",
  "searchDBMxNet",
  "searchReversoContext",
].forEach((id) => {
  document.getElementById(id).onclick = openDictionarySearch;
});

document.getElementById("knownButton").onclick = () =>
  startClassification("known");
document.getElementById("unlearnedButton").onclick = () =>
  startClassification("unlearned");
document.getElementById("learningButton").onclick = () =>
  startClassification("learning");

document.getElementById("btnSaveScore").onclick = saveDailyCard;
document.getElementById("btnShareScore").onclick = shareDailyCard;
document.getElementById("test2moveTop").onclick = finishQuiz;
document.getElementById("test2all").onclick = () => startQuiz("all");
document.getElementById("test2learning").onclick = () => startQuiz("learning");

[...document.getElementsByClassName("moveTop")].forEach((btn) => {
  btn.onclick = goToTop;
});

[...document.getElementById("choices").children].forEach((btn) => {
  btn.onclick = onQuizChoiceClick;
});

for (let i = 0; i < progressBars.length; i++) {
  progressBars[i].onclick = (event) => startQuiz("seq", event.currentTarget);
}

modalNode.addEventListener("shown.bs.modal", () => {
  const voiceBtn = document.getElementById("modal-voice");
  const en = voiceBtn.previousElementSibling.textContent;
  document.getElementById("cse-search-input-box-id").value = en;
  document.getElementById("searchResults").classList.add("d-none");
  if (localStorage.getItem("voice") !== "0") {
    speakEnglish(en, 3);
  }
});

document.getElementById("test2voice").onclick = (event) => {
  const text = event.target.previousElementSibling.textContent;
  speakEnglish(text, 3);
};

document.getElementById("modal-voice").onclick = (event) => {
  const text = event.target.previousElementSibling.textContent;
  speakEnglish(text, 3);
};

getResultRows().forEach((row) => {
  const button = row.children[0].firstChild;
  button.onclick = () => {
    speakEnglish(row.children[1].textContent, 1);
  };
});

document.addEventListener("click", unlockAudio, { once: true });
document.addEventListener("keydown", unlockAudio, { once: true });
