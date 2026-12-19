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

/**
 * Milestones shown as badges on the daily card while they hold, and
 * celebrated once with a milestone card when first achieved.
 * 全問正解 means every word of the level is known (e.g. all 200).
 */
function milestonesFor({ answered, streak, known, plan }) {
  const list = [];
  if (plan > 0 && known >= plan) list.push({ id: "clear", label: "全問正解" });
  if (answered >= 100) list.push({ id: "hundred", label: "100問達成" });
  if (streak >= 30) list.push({ id: "streak30", label: "30日連続" });
  else if (streak >= 7) list.push({ id: "streak7", label: "7日連続" });
  return list;
}

const MILESTONE_SEEN_KEY = "vocabeeMilestonesSeen";

function loadMilestonesSeen() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MILESTONE_SEEN_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Milestones not yet celebrated; clear is once per level, rest per day. */
function newMilestones(milestones, seen, date, level) {
  return milestones.filter((m) => {
    const key = m.id === "clear" ? `clear:${level}` : `${date}:${m.id}`;
    return !seen.includes(key);
  });
}

function markMilestonesSeen(milestones, date, level) {
  const seen = loadMilestonesSeen();
  for (const m of milestones) {
    const key = m.id === "clear" ? `clear:${level}` : `${date}:${m.id}`;
    if (!seen.includes(key)) seen.push(key);
  }
  try {
    localStorage.setItem(MILESTONE_SEEN_KEY, JSON.stringify(seen.slice(-200)));
  } catch {
    // Storage unavailable; the celebration may repeat.
  }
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

/**
 * Gold medal badge drawn in canvas (no external asset), shown when the
 * whole level is clear. Ribbon carries the label.
 */
/**
 * Per-level colors so each level's badge and milestone card look
 * different: disc gradient, card background tint, ray color.
 * Bands follow getLevelLabel thresholds (21 bands); early bands get
 * curated hues, later bands rotate by a fixed step.
 */
const LEVEL_BAND_LIMITS = [
  200,
  400,
  600,
  1000,
  1200,
  1600,
  2200,
  3000,
  5000,
  7000,
  9000,
  10000,
  12000,
  15000,
  17000,
  18000,
  20000,
  22000,
  25000,
  27000,
  28000,
];

function levelBandIndex(level) {
  const index = LEVEL_BAND_LIMITS.findIndex((limit) => level <= limit);
  return index === -1 ? LEVEL_BAND_LIMITS.length : index;
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60
    ? [c, x, 0]
    : h < 120
    ? [x, c, 0]
    : h < 180
    ? [0, c, x]
    : h < 240
    ? [0, x, c]
    : h < 300
    ? [x, 0, c]
    : [c, 0, x];
  const hex = (v) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function levelPalette(level) {
  // Curated hues for the early bands (小6..社会人), then rotate.
  const earlyHues = [356, 212, 265, 175, 140, 28, 330, 240, 42];
  const band = levelBandIndex(level);
  const hue = band < earlyHues.length
    ? earlyHues[band]
    : (earlyHues[earlyHues.length - 1] + (band - earlyHues.length + 1) * 137) %
      360;
  return {
    disc: [
      hslToHex(hue, 0.62, 0.46),
      hslToHex(hue, 0.72, 0.36),
      hslToHex(hue, 0.78, 0.26),
    ],
    bg: hslToHex(hue, 0.75, 0.96),
    bgDark: [hslToHex(hue, 0.65, 0.32), hslToHex(hue, 0.75, 0.16)],
    ray: "rgba(255, 255, 255, 0.09)",
  };
}

function drawClearMedal(
  ctx,
  cx,
  cy,
  r,
  label,
  font,
  palette = levelPalette(200),
) {
  // Outer gold rim with a beaded edge.
  const rim = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  rim.addColorStop(0, "#ffe9a3");
  rim.addColorStop(0.35, "#f2c94c");
  rim.addColorStop(0.65, "#d99a16");
  rim.addColorStop(1, "#a86e08");
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#fff3c4";
  const beads = 36;
  for (let i = 0; i < beads; i++) {
    const a = (i / beads) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(
      cx + Math.cos(a) * r * 0.93,
      cy + Math.sin(a) * r * 0.93,
      r * 0.028,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  // Deep red inner disc with a soft highlight.
  const disc = ctx.createRadialGradient(
    cx - r * 0.3,
    cy - r * 0.35,
    r * 0.1,
    cx,
    cy,
    r * 0.85,
  );
  disc.addColorStop(0, palette.disc[0]);
  disc.addColorStop(0.55, palette.disc[1]);
  disc.addColorStop(1, palette.disc[2]);
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffe9a3";
  ctx.lineWidth = Math.max(2, r * 0.025);
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.84, 0, Math.PI * 2);
  ctx.stroke();

  // Laurel: pointed leaves in two staggered rows per side.
  const leafGold = ctx.createLinearGradient(cx, cy - r, cx, cy + r);
  leafGold.addColorStop(0, "#ffe9a3");
  leafGold.addColorStop(1, "#d99a16");
  ctx.fillStyle = leafGold;
  const leaf = (lx, ly, angle, len, wid) => {
    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-len / 2, 0);
    ctx.quadraticCurveTo(0, -wid, len / 2, 0);
    ctx.quadraticCurveTo(0, wid, -len / 2, 0);
    ctx.fill();
    ctx.restore();
  };
  for (const side of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const t = i / 7;
      const angle = Math.PI * (0.82 - t * 0.68) * side + Math.PI / 2;
      const lx = cx + Math.cos(angle) * r * 0.66;
      const ly = cy + Math.sin(angle) * r * 0.66;
      leaf(
        lx,
        ly,
        angle + (side > 0 ? 0.55 : Math.PI - 0.55),
        r * 0.3,
        r * 0.085,
      );
      const a2 = angle - side * 0.13;
      leaf(
        cx + Math.cos(a2) * r * 0.58,
        cy + Math.sin(a2) * r * 0.58,
        a2 + (side > 0 ? 0.55 : Math.PI - 0.55),
        r * 0.22,
        r * 0.065,
      );
    }
  }

  // Inner glow behind the crown so the inside shines too.
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.62);
  glow.addColorStop(0, "rgba(255, 240, 180, 0.5)");
  glow.addColorStop(0.6, "rgba(255, 240, 180, 0.18)");
  glow.addColorStop(1, "rgba(255, 240, 180, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.62, 0, Math.PI * 2);
  ctx.fill();

  // Crown: band, three spikes with ball tips, center gem.
  const crownGold = ctx.createLinearGradient(
    cx,
    cy - r * 0.4,
    cx,
    cy + r * 0.3,
  );
  crownGold.addColorStop(0, "#ffe9a3");
  crownGold.addColorStop(0.6, "#f2c94c");
  crownGold.addColorStop(1, "#c98a10");
  ctx.fillStyle = crownGold;
  const w = r * 0.78;
  const baseY = cy + r * 0.22;
  const topY = cy - r * 0.3;
  ctx.beginPath();
  ctx.moveTo(cx - w / 2, baseY);
  ctx.lineTo(cx - w / 2, topY + r * 0.08);
  ctx.lineTo(cx - w * 0.24, cy - r * 0.02);
  ctx.lineTo(cx, topY - r * 0.1);
  ctx.lineTo(cx + w * 0.24, cy - r * 0.02);
  ctx.lineTo(cx + w / 2, topY + r * 0.08);
  ctx.lineTo(cx + w / 2, baseY);
  ctx.closePath();
  ctx.fill();
  ctx.fillRect(cx - w / 2, baseY, w, r * 0.09);
  ctx.fillStyle = "rgba(255,255,255,0.45)";
  ctx.fillRect(cx - w / 2, baseY, w, r * 0.03);
  ctx.fillStyle = crownGold;
  for (const dx of [-w / 2, 0, w / 2]) {
    ctx.beginPath();
    ctx.arc(
      cx + dx,
      dx === 0 ? topY - r * 0.13 : topY + r * 0.05,
      r * 0.045,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  ctx.fillStyle = palette.disc[0];
  ctx.beginPath();
  ctx.arc(cx, cy + r * 0.1, r * 0.055, 0, Math.PI * 2);
  ctx.fill();

  // Sparkles on the rim.
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  const sparkle = (sx, sy, s) => {
    ctx.beginPath();
    ctx.moveTo(sx, sy - s);
    ctx.quadraticCurveTo(sx, sy, sx + s, sy);
    ctx.quadraticCurveTo(sx, sy, sx, sy + s);
    ctx.quadraticCurveTo(sx, sy, sx - s, sy);
    ctx.quadraticCurveTo(sx, sy, sx, sy - s);
    ctx.fill();
  };
  sparkle(cx - r * 0.72, cy - r * 0.62, r * 0.13);
  sparkle(cx + r * 0.8, cy + r * 0.28, r * 0.09);
  sparkle(cx + r * 0.35, cy - r * 0.78, r * 0.07);
  // Specular sweep across the disc, clipped to the medal.
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  const shine = ctx.createLinearGradient(
    cx - r,
    cy - r,
    cx + r * 0.4,
    cy + r * 0.4,
  );
  shine.addColorStop(0, "rgba(255,255,255,0.55)");
  shine.addColorStop(0.35, "rgba(255,255,255,0.18)");
  shine.addColorStop(0.55, "rgba(255,255,255,0)");
  ctx.fillStyle = shine;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  const glint = ctx.createRadialGradient(
    cx - r * 0.55,
    cy - r * 0.6,
    0,
    cx - r * 0.55,
    cy - r * 0.6,
    r * 0.5,
  );
  glint.addColorStop(0, "rgba(255,255,255,0.75)");
  glint.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = glint;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  ctx.restore();

  // Ribbon banner with fold shading and gold trim.
  const ribbonY = cy + r * 0.56;
  const ribbonH = r * 0.46;
  const ribbonW = r * 2.3;
  const ribbon = ctx.createLinearGradient(cx, ribbonY, cx, ribbonY + ribbonH);
  ribbon.addColorStop(0, "#d93a44");
  ribbon.addColorStop(0.5, "#c1272d");
  ribbon.addColorStop(1, "#9c1a22");
  ctx.fillStyle = ribbon;
  ctx.beginPath();
  ctx.moveTo(cx - ribbonW / 2, ribbonY);
  ctx.lineTo(cx + ribbonW / 2, ribbonY);
  ctx.lineTo(cx + ribbonW / 2 - r * 0.2, ribbonY + ribbonH / 2);
  ctx.lineTo(cx + ribbonW / 2, ribbonY + ribbonH);
  ctx.lineTo(cx - ribbonW / 2, ribbonY + ribbonH);
  ctx.lineTo(cx - ribbonW / 2 + r * 0.2, ribbonY + ribbonH / 2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "rgba(0,0,0,0.18)";
  ctx.fillRect(cx - ribbonW / 2 + r * 0.2, ribbonY, r * 0.07, ribbonH);
  ctx.fillRect(cx + ribbonW / 2 - r * 0.27, ribbonY, r * 0.07, ribbonH);
  ctx.strokeStyle = "#ffe9a3";
  ctx.lineWidth = Math.max(2, r * 0.03);
  ctx.beginPath();
  ctx.moveTo(cx - ribbonW / 2 + r * 0.16, ribbonY + r * 0.05);
  ctx.lineTo(cx + ribbonW / 2 - r * 0.16, ribbonY + r * 0.05);
  ctx.moveTo(cx - ribbonW / 2 + r * 0.16, ribbonY + ribbonH - r * 0.05);
  ctx.lineTo(cx + ribbonW / 2 - r * 0.16, ribbonY + ribbonH - r * 0.05);
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.font = font(800, r * 0.27);
  ctx.fillText(label, cx, ribbonY + ribbonH * 0.72);
  ctx.textAlign = "left";
}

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

  const palette = levelPalette(currentLevel);
  const bg = ctx.createRadialGradient(
    CARD_WIDTH / 2,
    268,
    80,
    CARD_WIDTH / 2,
    268,
    760,
  );
  bg.addColorStop(0, palette.bgDark[0]);
  bg.addColorStop(1, palette.bgDark[1]);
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
  const knownEl = document.getElementById("known");
  const known = knownEl ? parseInt(knownEl.textContent, 10) || 0 : 0;
  const plan = typeof currentLevel === "number" ? getPlanSize(currentLevel) : 0;

  ctx.fillStyle = "rgba(31, 35, 40, 0.12)";
  ctx.fillRect(56, 176, CARD_WIDTH - 112, 2);

  // Left: today's numbers.
  const today = dateKey(now);
  const { answered, correct, first, repeat, up, down } = dailyStats(
    log,
    today,
  );
  const rate = answered > 0 ? Math.round((correct / answered) * 100) : null;
  const milestones = milestonesFor({ answered, streak, known, plan });

  ctx.font = font(600, 30);
  ctx.fillStyle = muted;
  ctx.fillText("今日解いた", 56, 220);
  ctx.font = font(800, 118);
  ctx.fillStyle = ink;
  ctx.fillText(String(answered), 52, 336);

  const subStats = [
    ["正解", `${correct}`],
    ["正解率", rate === null ? "—" : `${rate}%`],
  ];
  subStats.forEach(([label, value], i) => {
    const x = 56 + i * 248;
    ctx.font = font(600, 28);
    ctx.fillStyle = muted;
    ctx.fillText(label, x, 400);
    ctx.font = font(800, 64);
    ctx.fillStyle = ink;
    ctx.fillText(value, x, 468);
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
    ctx.fillText("四択テストで草を育てよう", 56, 536);
  } else {
    breakdown.forEach(([label, value, color], i) => {
      const x = 56 + i * 124;
      ctx.font = font(600, 24);
      ctx.fillStyle = muted;
      ctx.fillText(label, x, 516);
      ctx.font = font(800, 40);
      ctx.fillStyle = color;
      ctx.fillText(value, x, 560);
    });
  }

  // Milestone stamp in the blank right of 今日解いた.
  if (milestones.length > 0 && milestones[0].id === "clear") {
    drawClearMedal(
      ctx,
      408,
      238,
      72,
      "LEVEL CLEAR!",
      font,
      levelPalette(currentLevel),
    );
  } else if (milestones.length > 0) {
    const top = milestones[0];
    const stampLabel = top.label;
    ctx.save();
    ctx.translate(408, 252);
    ctx.rotate(-8 * Math.PI / 180);
    ctx.strokeStyle = "#ff8589";
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, 76, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, 64, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#ff8589";
    ctx.textAlign = "center";
    ctx.font = font(700, 13);
    ctx.fillText("大変よくできました", 0, -30);
    ctx.font = font(800, 30);
    ctx.fillText("はなまる", 0, 12);
    ctx.font = font(800, 18);
    ctx.fillText(stampLabel, 0, 46);
    ctx.restore();
    ctx.textAlign = "left";
  }

  // Right: grass of the most recent 200 questions. No legend here;
  // the breakdown on the left already explains the colors.
  // Cell 26px + gap 5px: width = 20*26 + 19*5 = 615, height = 10*26 + 9*5 = 305.
  const cell = 26;
  const gap = 5;
  const gridX = CARD_WIDTH - 56 - (GRASS_COLS * cell + (GRASS_COLS - 1) * gap);
  const gridY = 220;
  ctx.font = font(600, 28);
  ctx.fillStyle = muted;
  ctx.fillText(`直近${GRASS_CELLS}問`, gridX, 204);
  if (streak > 0) {
    const badgeText = `${streak}日連続`;
    ctx.font = font(700, 24);
    const badgeW = ctx.measureText(badgeText).width + 28;
    const badgeX = CARD_WIDTH - 56 - badgeW;
    ctx.fillStyle = "rgba(48, 161, 78, 0.12)";
    roundRectPath(ctx, badgeX, 178, badgeW, 36, 18);
    ctx.fill();
    ctx.fillStyle = green;
    ctx.fillText(badgeText, badgeX + 14, 204);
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
    milestones,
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
    milestones,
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
  maybeCelebrateMilestone(milestones, dateLabel);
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

let milestoneCardDataUrl = "";
let milestoneLabel = "";

function drawMilestoneCard(milestone, dateLabel) {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  const font = (weight, size) =>
    `${weight} ${size}px system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif`;
  const ink = "#1f2328";
  const muted = "#656d76";
  const green = "#1a7f37";
  const palette = levelPalette(currentLevel);
  const bg = ctx.createRadialGradient(
    CARD_WIDTH / 2,
    268,
    80,
    CARD_WIDTH / 2,
    268,
    760,
  );
  bg.addColorStop(0, palette.bgDark[0]);
  bg.addColorStop(1, palette.bgDark[1]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.strokeStyle = "rgba(255,255,255,0.25)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, CARD_WIDTH - 2, CARD_HEIGHT - 2);
  ctx.textBaseline = "alphabetic";

  // Title top-left.
  ctx.font = font(700, 48);
  ctx.fillStyle = "#ffffff";
  ctx.fillText("英単語 ", 64, 112);
  ctx.fillStyle = "#7ee2a0";
  ctx.fillText("Voca", 64 + ctx.measureText("英単語 ").width, 112);
  ctx.fillStyle = "#ffffff";
  ctx.fillText("bee", 64 + ctx.measureText("英単語 Voca").width, 112);

  // Sunburst rays and confetti behind the badge.
  ctx.save();
  ctx.translate(CARD_WIDTH / 2, 268);
  ctx.fillStyle = palette.ray;
  for (let i = 0; i < 12; i++) {
    ctx.rotate(Math.PI / 6);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-46, -330);
    ctx.lineTo(46, -330);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const confettiColors = [
    "#30a14e",
    "#54aeff",
    "#f2c94c",
    "#ff8182",
    "#ffffff",
  ];
  // Random on every display, so each person's card differs; pieces
  // avoid the title, the badge, and the date/level/URL lines.
  const inBadge = (x, y) => {
    const dx = x - CARD_WIDTH / 2;
    const dy = y - 268;
    return dx * dx + dy * dy < 265 * 265;
  };
  for (let i = 0; i < 56; i++) {
    let fx = 0;
    let fy = 0;
    for (let tries = 0; tries < 20; tries++) {
      fx = Math.random() * CARD_WIDTH;
      fy = Math.random() * 470;
      if (fx < 580 && fy < 140) continue; // 英単語 Vocabee title
      if (inBadge(fx, fy)) continue; // medal / stamp incl. 全問正解 ribbon
      break;
    }
    if (inBadge(fx, fy) || (fx < 580 && fy < 140)) continue;
    ctx.fillStyle = confettiColors[i % confettiColors.length];
    ctx.globalAlpha = 0.35 + Math.random() * 0.5;
    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(Math.random() * Math.PI);
    if (i % 5 === 4) {
      ctx.beginPath();
      ctx.arc(0, 0, 3 + Math.random() * 4, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const w = 8 + Math.random() * 12;
      const h = 4 + Math.random() * 7;
      ctx.fillRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  // Center: medal for a level clear, hanamaru stamp otherwise.
  if (milestone.id === "clear") {
    drawClearMedal(ctx, CARD_WIDTH / 2, 268, 196, "全問正解", font, palette);
  } else {
    ctx.save();
    ctx.translate(CARD_WIDTH / 2, 280);
    ctx.rotate(-8 * Math.PI / 180);
    ctx.strokeStyle = "#ff8589";
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(0, 0, 196, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, 0, 172, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#ff8589";
    ctx.textAlign = "center";
    ctx.font = font(700, 30);
    ctx.fillText("大変よくできました", 0, -78);
    ctx.font = font(800, 76);
    ctx.fillText("はなまる", 0, 38);
    ctx.font = font(700, 40);
    ctx.fillText(milestone.label, 0, 116);
    ctx.restore();
    ctx.textAlign = "left";
  }

  // Date and level only, centered under the badge.
  const levelFrom = document.getElementById("levelFrom").textContent;
  const levelTo = document.getElementById("levelTo").textContent;
  const levelText = document.getElementById("levelText").textContent;
  ctx.textAlign = "center";
  ctx.font = font(700, 34);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(
    `${dateLabel} ${levelFrom}-${levelTo} ${levelText}水準`,
    CARD_WIDTH / 2,
    540,
  );
  ctx.font = font(500, 25);
  ctx.fillStyle = "rgba(255,255,255,0.75)";
  ctx.fillText("marmooo.github.io/vocabee", CARD_WIDTH / 2, 592);
  ctx.textAlign = "left";
  return canvas;
}

// Debug switch for the ?milestone= preview below. Keep false in
// production; flip to true only while debugging the celebration.
const MILESTONE_PREVIEW_ENABLED = false;

const MILESTONE_PREVIEW = {
  clear: { id: "clear", label: "全問正解" },
  hundred: { id: "hundred", label: "100問達成" },
  streak7: { id: "streak7", label: "7日連続" },
  streak30: { id: "streak30", label: "30日連続" },
};

function showMilestonePanel(milestone, dateLabel) {
  const panel = document.getElementById("milestonePanel");
  if (!panel) return;
  milestoneLabel = milestone.label;
  milestoneCardDataUrl = drawMilestoneCard(milestone, dateLabel)
    .toDataURL("image/png");
  const img = document.getElementById("milestoneCard");
  img.src = milestoneCardDataUrl;
  img.alt = `${milestone.label}の記念カード`;
  document.getElementById("milestoneTitle").textContent =
    `${milestone.label}を達成しました！`;
  panel.classList.remove("d-none");
}

function maybeCelebrateMilestone(milestones, dateLabel) {
  const panel = document.getElementById("milestonePanel");
  if (!panel) return;
  // Reproduction aid, debug only (see MILESTONE_PREVIEW_ENABLED):
  // ?milestone=clear (or hundred/streak7/streak30) shows the panel
  // without touching the seen set.
  const previewId = new URLSearchParams(location.search).get("milestone");
  if (MILESTONE_PREVIEW_ENABLED && previewId && MILESTONE_PREVIEW[previewId]) {
    showMilestonePanel(MILESTONE_PREVIEW[previewId], dateLabel);
    return;
  }
  if (milestones.length === 0) return;
  const fresh = newMilestones(
    milestones,
    loadMilestonesSeen(),
    dateKey(),
    currentLevel,
  );
  if (fresh.length === 0) return;
  markMilestonesSeen(fresh, dateKey(), currentLevel);
  showMilestonePanel(fresh[0], dateLabel);
}

function saveMilestoneCard() {
  if (!milestoneCardDataUrl) return;
  const a = document.createElement("a");
  a.href = milestoneCardDataUrl;
  a.download = `vocabee-milestone-${dateKey()}.png`;
  a.click();
}

async function shareMilestoneCard() {
  if (!milestoneCardDataUrl) return;
  const url = "https://marmooo.github.io/vocabee/";
  const text =
    `英単語 Vocabee で「${milestoneLabel}」を達成しました！ #英単語Vocabee`;
  try {
    const blob = await (await fetch(milestoneCardDataUrl)).blob();
    const file = new File([blob], `vocabee-milestone-${dateKey()}.png`, {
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
    // The card drawn in parseProblemRange() read the known counter
    // before it was loaded (still 0), so an already-clear level
    // would show no medal until the next answer. Redraw now.
    renderDailyCard();
    refreshSheetChunks();
  });
}

// ---------------------------------------------------------------------------
// Test print sheet
// ---------------------------------------------------------------------------

/**
 * Split `total` words into sheets of `per` questions.
 * @param {number} total
 * @param {number} per questions per sheet (clamped to 1..50)
 * @returns {{start: number, end: number}[]} half-open index ranges
 */
function sheetChunks(total, per) {
  const size = Math.max(1, Math.min(50, total, Math.floor(per) || 50));
  const chunks = [];
  for (let start = 0; start < total; start += size) {
    chunks.push({ start, end: Math.min(total, start + size) });
  }
  return chunks;
}

// The CSV joins alternative meanings with "|", an internal format:
// show 、 between Japanese meanings and ", " between English ones.
function displayJa(ja) {
  return ja.replace(/［[^［]*］/g, "").replaceAll("|", "、");
}

function displayEn(en) {
  return en.replaceAll("|", ", ");
}

/**
 * Shrink class for long sheet text; anything still too long wraps
 * onto a second line (see .answer-line / .prompt in the sheet CSS).
 * Widths: one column is ~24 characters at the base size.
 */
/**
 * Prompt column width in em, sized to the longest prompt on the
 * sheet so the answer column gets the rest. Full-width characters
 * count 1em, half-width 0.55em; capped so answers keep room.
 */
function promptColumnEm(prompts) {
  let max = 0;
  for (const text of prompts) {
    let width = 0;
    for (const ch of text) {
      width += ch.codePointAt(0) > 0xff ? 1 : 0.55;
    }
    max = Math.max(max, width);
  }
  return Math.min(12, max + 0.6);
}

/**
 * Printed row height in mm so one sheet fills an A4 portrait page:
 * 297mm - 20mm margins - ~14mm header/footer - heading block
 * (~31mm heading block incl. safety margin; the running
 * clamped so few-question sheets keep a writable row height.
 */
function rowHeightMm(count, answers) {
  const rows = Math.max(1, Math.ceil(count / 2));
  const available = 224;
  return Math.min(18, Math.max(8, available / rows));
}

function fitClass(text) {
  if (text.length > 22) return "fit-xs";
  if (text.length > 15) return "fit-s";
  return "fit";
}

/**
 * Pick the words for one sheet.
 * @param {Array} words wordList entries [en, ja, state]
 * @param {number} per questions per sheet
 * @param {number} chunkIndex
 * @param {boolean} shuffleOn
 * @returns {{items: Array, chunk: {start: number, end: number}, chunkCount: number}}
 */
function sheetItems(words, per, chunkIndex, shuffleOn) {
  const chunks = sheetChunks(words.length, per);
  const index = Math.max(0, Math.min(chunks.length - 1, chunkIndex));
  const chunk = chunks[index];
  const items = words.slice(chunk.start, chunk.end);
  return {
    items: shuffleOn ? shuffle(items.slice()) : items,
    chunk,
    chunkCount: chunks.length,
  };
}

function refreshSheetChunks() {
  const perInput = document.getElementById("sheetPer");
  const chunkSelect = document.getElementById("sheetChunk");
  if (!perInput || !chunkSelect || wordList.length === 0) return;
  const levelFrom = Number(document.getElementById("levelFrom").textContent) ||
    1;
  const chunks = sheetChunks(wordList.length, Number(perInput.value));
  const prev = chunkSelect.value || "all";
  chunkSelect.textContent = "";
  const allOption = document.createElement("option");
  allOption.value = "all";
  allOption.textContent = `全範囲（${levelFrom}-${
    levelFrom + wordList.length - 1
  }）`;
  chunkSelect.appendChild(allOption);
  chunks.forEach((chunk, i) => {
    const option = document.createElement("option");
    option.value = String(i);
    option.textContent = `第${i + 1}回（${levelFrom + chunk.start}-${
      levelFrom + chunk.end - 1
    }）`;
    chunkSelect.appendChild(option);
  });
  chunkSelect.value = prev === "all"
    ? "all"
    : String(Math.min(Number(prev) || 0, chunks.length - 1));
}

function buildPrintSheet() {
  if (wordList.length === 0) return;
  const chunkValue = document.getElementById("sheetChunk").value;
  const wholeUnit = chunkValue === "all";
  const per = Number(document.getElementById("sheetPer").value);
  const shuffleOn = document.getElementById("sheetShuffle").checked;
  const withAnswers = document.getElementById("sheetAnswers").checked;
  const englishToJapanese = document.getElementById("testType1").checked;
  const levelFrom = Number(document.getElementById("levelFrom").textContent) ||
    1;
  const levelTo = document.getElementById("levelTo").textContent;
  const levelText = getLevelLabel(currentLevel);
  const now = new Date();
  const dateLabel =
    `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日` +
    `\u2009(${"日月火水木金土"[now.getDay()]})`;

  // 全範囲 prints every chunk as its own sheet (1枚N問 each);
  // a single 第k回 prints just that chunk.
  const chunkCount = sheetChunks(wordList.length, per).length;
  const sheetIndexes = wholeUnit
    ? Array.from({ length: chunkCount }, (_, i) => i)
    : [Number(chunkValue) || 0];
  const sheets = sheetIndexes.map((index) => ({
    index,
    ...sheetItems(wordList, per, index, shuffleOn),
  }));
  const rangeOf = (chunk) =>
    `${levelFrom + chunk.start}-${levelFrom + chunk.end - 1}`;
  const headerRange = wholeUnit
    ? `${levelFrom}-${levelFrom + wordList.length - 1}`
    : rangeOf(sheets[0].chunk);

  const prompts = sheets.flatMap(({ items }) =>
    items.map((entry) =>
      englishToJapanese ? displayEn(entry[0]) : displayJa(entry[1])
    )
  );
  const promptCol = `${promptColumnEm(prompts)}em`;

  const header = document.getElementById("printHeader");
  header.textContent = "";
  const headerLeft = document.createElement("span");
  headerLeft.textContent = "英単語 Vocabee テストプリント";
  const headerRight = document.createElement("span");
  headerRight.textContent =
    `${levelFrom}-${levelTo}・${levelText}水準 ${headerRange} ${
      englishToJapanese ? "英和" : "和英"
    }`;
  header.append(headerLeft, headerRight);
  const footer = document.getElementById("printFooter");
  footer.textContent = "";
  const footerLeft = document.createElement("span");
  footerLeft.textContent = dateLabel;
  const footerRight = document.createElement("span");
  footerRight.textContent = "marmooo.github.io/vocabee";
  footer.append(footerLeft, footerRight);

  const sheet = document.getElementById("printSheet");
  sheet.textContent = "";

  const makeGrid = (items, filled) => {
    const grid = document.createElement("div");
    grid.className = "sheet-grid";
    grid.style.setProperty("--row-h", `${rowHeightMm(items.length, filled)}mm`);
    items.forEach((entry, i) => {
      const item = document.createElement("div");
      item.className = "sheet-item";
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = `(${i + 1})`;
      const prompt = document.createElement("span");
      prompt.className = "prompt";
      prompt.textContent = englishToJapanese
        ? displayEn(entry[0])
        : displayJa(entry[1]);
      prompt.classList.add(fitClass(prompt.textContent));
      const line = document.createElement("span");
      line.className = filled ? "answer-line filled" : "answer-line";
      if (filled) {
        // Same layout as the test side: the answer sits on the line.
        line.textContent = englishToJapanese
          ? displayJa(entry[1])
          : displayEn(entry[0]);
        line.classList.add(fitClass(line.textContent));
      }
      item.append(num, prompt, line);
      grid.appendChild(item);
    });
    return grid;
  };

  for (const { index, items, chunk } of sheets) {
    const page = document.createElement("div");
    page.className = "sheet-page";
    page.style.setProperty("--prompt-col", promptCol);

    const nameLine = document.createElement("div");
    nameLine.className = "sheet-name";
    const chunkLabel = document.createElement("span");
    chunkLabel.className = "sheet-chunk";
    chunkLabel.textContent = chunkCount > 1
      ? `第${index + 1}回（${rangeOf(chunk)}）`
      : `全${items.length}問`;
    nameLine.append(chunkLabel, "名前 ");
    const nameBlank = document.createElement("span");
    nameBlank.className = "blank";
    nameLine.append(nameBlank, "　点数 ");
    const scoreBlank = document.createElement("span");
    scoreBlank.className = "blank-short";
    nameLine.append(scoreBlank, ` / ${items.length}`);
    page.appendChild(nameLine);

    const instruction = document.createElement("div");
    instruction.className = "sheet-instruction";
    instruction.textContent = englishToJapanese
      ? "次の英単語の意味を書きなさい。"
      : "次の日本語にあう英単語を書きなさい。";
    page.appendChild(instruction);

    page.appendChild(makeGrid(items, false));
    sheet.appendChild(page);
  }

  if (withAnswers) {
    for (const { items, chunk } of sheets) {
      const answersPage = document.createElement("div");
      answersPage.className = "sheet-page sheet-answers";
      answersPage.style.setProperty("--prompt-col", promptCol);
      const answersTitle = document.createElement("h2");
      answersTitle.textContent = `答え（${rangeOf(chunk)}）`;
      answersPage.appendChild(answersTitle);
      answersPage.appendChild(makeGrid(items, true));
      sheet.appendChild(answersPage);
    }
  }

  document.getElementById("printOverlay").classList.remove("d-none");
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
document.getElementById("btnSaveMilestone").onclick = saveMilestoneCard;
document.getElementById("btnShareMilestone").onclick = shareMilestoneCard;
document.getElementById("btnCloseMilestone").onclick = () => {
  document.getElementById("milestonePanel").classList.add("d-none");
};
document.getElementById("test2moveTop").onclick = finishQuiz;
document.getElementById("test2all").onclick = () => startQuiz("all");
document.getElementById("sheetPer").onchange = refreshSheetChunks;
document.getElementById("btnSheet").onclick = buildPrintSheet;
document.getElementById("btnSheetPrint").onclick = () => globalThis.print();
document.getElementById("btnSheetClose").onclick = () => {
  document.getElementById("printOverlay").classList.add("d-none");
};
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
