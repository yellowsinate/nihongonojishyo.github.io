(() => {
  'use strict';

  const STORAGE_KEY = 'kotoba.cards.v1';
  const SYNC_STORAGE_KEY = 'kotoba.sync.v1';
  const GITHUB_API = 'https://api.github.com';
  const GIST_FILENAME = 'kotoba-cards.json';
  const GIST_DESCRIPTION = 'Котоба — словарик';
  const MINUTE = 60 * 1000;
  const DAY = 24 * 60 * MINUTE;
  const MAX_INTERVAL = 3650;
  const RATINGS = ['again', 'hard', 'good', 'easy'];
  const RATING_KEYS = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
  const RATING_LABELS = { again: 'Забыла', hard: 'Трудно', good: 'Помню', easy: 'Легко' };
  const STATUS_META = {
    new: { label: 'Новое' },
    due: { label: 'Пора повторить' },
    learning: { label: 'Учу' },
    learned: { label: 'Хорошо помню' }
  };
  const REVIEW_MODES = ['cards', 'choice', 'type-ja', 'type-ru'];
  const REVIEW_MODE_TITLES = {
    cards: 'Карточки',
    choice: '1 из 4',
    'type-ja': 'Ввод по-японски',
    'type-ru': 'Ввод по-русски'
  };
  const DISTRACTOR_TRANSLATIONS = [
    'погода', 'поезд', 'яблоко', 'письмо', 'утро', 'работа', 'книга', 'время',
    'дорога', 'море', 'музыка', 'окно', 'друг', 'город', 'вечер', 'ручка',
    'хлеб', 'вода', 'снег', 'ответ', 'мечта', 'дерево', 'солнце', 'чай'
  ];

  const SAMPLE_WORDS = [
    {
      japanese: '勉強',
      reading: 'べんきょう',
      translation: 'учёба, занятия',
      example: '毎日日本語を勉強します。 — Каждый день я занимаюсь японским.'
    },
    {
      japanese: '食べる',
      reading: 'たべる',
      translation: 'есть, кушать',
      example: '朝ごはんを食べます。 — Я завтракаю.'
    },
    {
      japanese: '猫',
      reading: 'ねこ',
      translation: 'кошка',
      example: 'うちに猫が二匹います。 — У меня дома две кошки.'
    },
    {
      japanese: 'ありがとう',
      reading: 'ありがとう',
      translation: 'спасибо',
      example: '手伝ってくれてありがとう。 — Спасибо, что помог.'
    },
    {
      japanese: '明日',
      reading: 'あした',
      translation: 'завтра',
      example: '明日は休みです。 — Завтра выходной.'
    },
    {
      japanese: '静か',
      reading: 'しずか',
      translation: 'тихий, спокойный',
      example: 'この図書館は静かです。 — Эта библиотека тихая.'
    }
  ];

  const collatorJa = new Intl.Collator('ja');
  const collatorRu = new Intl.Collator('ru');
  const monthDayFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' });
  const shortDateFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    cards: [],
    view: 'today',
    filter: 'all',
    search: '',
    sort: 'new',
    editingId: null,
    deletingId: null,
    review: null,
    pendingReview: null,
    closedWindows: new Set(),
    deleted: {},
    sync: { token: '', gistId: '', gistUrl: '', login: '', lastSyncAt: 0 }
  };

  const WINDOW_LABELS = {
    hero: 'словарик.exe',
    onboarding: 'как это работает',
    due: 'повторение',
    recent: 'недавние'
  };

  const dom = {};
  let storageLoadFailed = false;
  let lastStorageErrorAt = 0;
  let syncInFlight = false;
  let syncQueued = false;
  let syncDebounceTimer = null;
  let syncDeferred = false;
  let syncConnecting = false;
  let cloudStatus = { state: 'off', message: '' };

  // Helpers

  const ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function h(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ESCAPE_MAP[character]);
  }

  function icon(name, extraClass = '') {
    return `<svg class="icon${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function pixelArt(name, extraClass = '') {
    return `<svg class="pixel-art${extraClass ? ` ${extraClass}` : ''}" viewBox="0 0 32 32" shape-rendering="crispEdges" aria-hidden="true"><use href="#art-${name}"></use></svg>`;
  }

  function createId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function round2(value) {
    return Math.round(value * 100) / 100;
  }

  function numberOr(value, fallback) {
    return Number.isFinite(value) ? value : fallback;
  }

  function validTime(value) {
    return Number.isFinite(value) && value > 0 && value < 8.64e15;
  }

  function cleanLine(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim().slice(0, maxLength);
  }

  function cleanMultiline(value, maxLength) {
    if (typeof value !== 'string') return '';
    return value.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim().slice(0, maxLength);
  }

  function normalizeForCompare(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru-RU');
  }

  function normalizeSearch(value) {
    return String(value ?? '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').trim();
  }

  function katakanaToHiragana(text) {
    return String(text ?? '').replace(/[\u30A1-\u30F6]/g, (character) => String.fromCharCode(character.charCodeAt(0) - 0x60));
  }

  function normalizeTyped(value, russian = false) {
    let text = String(value ?? '').normalize('NFKC').toLocaleLowerCase('ru-RU');
    if (russian) text = text.replace(/ё/g, 'е');
    else text = katakanaToHiragana(text);
    return text
      .replace(/[\s\u3000]+/g, '')
      .replace(/[.,!?;:…'"«»„“”()\[\]{}<>—–\-_/\\、。，！？「」『』・]/g, '');
  }

  function translationAnswerKeys(translation) {
    const raw = String(translation ?? '');
    const parts = raw
      .split(/[,;/()\[\]{}]|\s+[—–-]\s+/)
      .map((part) => part.trim())
      .filter(Boolean);
    const keys = new Set();
    [raw, ...parts].forEach((part) => {
      const key = normalizeTyped(part, true);
      if (key) keys.add(key);
    });
    return [...keys];
  }

  function checkTypedAnswer(card, quizMode, value) {
    if (quizMode === 'type-ja') {
      const input = normalizeTyped(value, false);
      if (!input) return false;
      return [card.japanese, card.reading].some((answer) => {
        const key = normalizeTyped(answer, false);
        return key && key === input;
      });
    }
    const input = normalizeTyped(value, true);
    if (!input) return false;
    return translationAnswerKeys(card.translation).includes(input);
  }

  function shuffle(items, random = Math.random) {
    const result = [...items];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(random() * (index + 1));
      [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
    }
    return result;
  }

  function buildChoiceOptions(card, cards, random = Math.random) {
    const correctKeys = new Set(translationAnswerKeys(card.translation));
    const options = [{ text: card.translation, correct: true }];
    const candidates = [];
    const reservedKeys = new Set(correctKeys);

    cards.forEach((other) => {
      if (other.id === card.id) return;
      const keys = translationAnswerKeys(other.translation);
      if (keys.length === 0 || keys.some((key) => reservedKeys.has(key))) return;
      keys.forEach((key) => reservedKeys.add(key));
      candidates.push(other.translation);
    });

    const fallback = DISTRACTOR_TRANSLATIONS.filter((text) => {
      const keys = translationAnswerKeys(text);
      return keys.length > 0 && !keys.some((key) => reservedKeys.has(key));
    });

    const usedKeys = new Set(correctKeys);
    const pool = shuffle(candidates, random).concat(shuffle(fallback, random));
    pool.forEach((text) => {
      if (options.length >= 4) return;
      const keys = translationAnswerKeys(text);
      if (keys.length === 0 || keys.some((key) => usedKeys.has(key))) return;
      keys.forEach((key) => usedKeys.add(key));
      options.push({ text, correct: false });
    });

    return shuffle(options, random);
  }

  function jpPromptClass(base, text) {
    const length = Array.from(String(text ?? '')).length;
    const size = length > 42
      ? ' is-extreme-long'
      : (length > 20 ? ' is-very-long' : (length > 10 ? ' is-long' : ''));
    return `${base} quiz-prompt--jp${size}`;
  }

  function ruPromptClass(base, text) {
    const length = String(text ?? '').length;
    const size = length > 90 ? ' is-long' : (length > 50 ? ' is-medium' : '');
    return `${base} quiz-prompt--ru${size}`;
  }

  function plural(count, one, few, many) {
    const absolute = Math.abs(count);
    const mod100 = absolute % 100;
    if (mod100 >= 11 && mod100 <= 14) return many;
    const mod10 = mod100 % 10;
    if (mod10 === 1) return one;
    if (mod10 >= 2 && mod10 <= 4) return few;
    return many;
  }

  function wordCount(count) {
    return `${count} ${plural(count, 'слово', 'слова', 'слов')}`;
  }

  function formatMonthDay(timestamp) {
    return monthDayFormatter.format(new Date(timestamp));
  }

  function formatShortDate(timestamp) {
    return shortDateFormatter.format(new Date(timestamp)).replace('.', '');
  }

  function formatDayCount(days) {
    return `${days} ${plural(days, 'день', 'дня', 'дней')}`;
  }

  function formatDuePhrase(timestamp, now = Date.now()) {
    const difference = timestamp - now;
    if (difference <= 0) return 'сейчас';
    if (difference < 60 * MINUTE) {
      return `через ${Math.max(1, Math.round(difference / MINUTE))} мин`;
    }
    if (difference < DAY) {
      return `через ${Math.max(1, Math.round(difference / (60 * MINUTE)))} ч`;
    }
    const days = Math.round(difference / DAY);
    if (days <= 1) return 'завтра';
    if (days <= 14) return `через ${formatDayCount(days)}`;
    return formatMonthDay(timestamp);
  }

  function formatAddedPhrase(timestamp, now = Date.now()) {
    const date = new Date(timestamp);
    const today = new Date(now);
    const startOfDay = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
    const dayDifference = Math.round((startOfDay(today) - startOfDay(date)) / DAY);
    if (dayDifference <= 0) return 'добавлено сегодня';
    if (dayDifference === 1) return 'добавлено вчера';
    return `добавлено ${formatShortDate(timestamp)}`;
  }

  function formatSessionDuration(milliseconds) {
    const totalSeconds = Math.max(1, Math.round(milliseconds / 1000));
    if (totalSeconds < 60) return `${totalSeconds} сек`;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds > 0 ? `${minutes} мин ${seconds} с` : `${minutes} мин`;
  }

  function dateStamp(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function showToast(message, type = 'success') {
    if (!dom.toastRegion) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `${icon(type === 'error' ? 'x' : 'check')}<span></span>`;
    toast.querySelector('span').textContent = message;
    dom.toastRegion.appendChild(toast);
    while (dom.toastRegion.children.length > 3) {
      dom.toastRegion.firstElementChild.remove();
    }
    window.setTimeout(() => {
      toast.classList.add('is-leaving');
      window.setTimeout(() => toast.remove(), 350);
    }, 3400);
  }

  function setText(element, text) {
    const value = String(text);
    if (element.textContent !== value) element.textContent = value;
  }

  // Storage and normalization

  function normalizeCard(raw, now = Date.now()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const japanese = cleanLine(raw.japanese, 80);
    const translation = cleanLine(raw.translation, 240);
    if (!japanese || !translation) return null;
    const reading = cleanLine(raw.reading, 120);
    const example = cleanMultiline(raw.example, 600);
    const reviews = Math.max(0, Math.floor(numberOr(raw.reviews, 0)));
    const interval = clamp(numberOr(raw.interval, 0), 0, MAX_INTERVAL);
    const ease = clamp(numberOr(raw.ease, 2.5), 1.3, 2.8);
    const createdAt = validTime(raw.createdAt) ? raw.createdAt : now;
    const lastReviewedAt = validTime(raw.lastReviewedAt) ? raw.lastReviewedAt : null;
    const updatedAt = validTime(raw.updatedAt) ? raw.updatedAt : Math.max(createdAt, lastReviewedAt || 0);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 100) : createId(),
      japanese,
      reading,
      translation,
      example,
      createdAt,
      updatedAt,
      dueAt: validTime(raw.dueAt) ? raw.dueAt : now,
      interval,
      ease,
      reviews,
      lapses: Math.max(0, Math.floor(numberOr(raw.lapses, 0))),
      correct: Math.max(0, Math.floor(numberOr(raw.correct, 0))),
      lastReviewedAt,
      lastRating: RATINGS.includes(raw.lastRating) ? raw.lastRating : null
    };
  }

  function normalizeDeleted(raw) {
    const deleted = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return deleted;
    Object.entries(raw).forEach(([id, timestamp]) => {
      if (typeof id === 'string' && id && validTime(timestamp)) {
        deleted[id.slice(0, 100)] = timestamp;
      }
    });
    return deleted;
  }

  function loadCardStore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { cards: [], deleted: {} };
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.cards) ? parsed.cards : []);
      const now = Date.now();
      const seenIds = new Set();
      const cards = [];
      list.forEach((item) => {
        const card = normalizeCard(item, now);
        if (!card) return;
        while (seenIds.has(card.id)) card.id = createId();
        seenIds.add(card.id);
        cards.push(card);
      });
      const deleted = !Array.isArray(parsed) && parsed ? normalizeDeleted(parsed.deleted) : {};
      return { cards, deleted };
    } catch (error) {
      console.warn('Котоба: не удалось прочитать сохранённый словарь.', error);
      storageLoadFailed = true;
      return { cards: [], deleted: {} };
    }
  }

  function emptySyncSettings() {
    return { token: '', gistId: '', gistUrl: '', login: '', lastSyncAt: 0 };
  }

  function loadSyncSettings() {
    try {
      const raw = window.localStorage.getItem(SYNC_STORAGE_KEY);
      if (!raw) return emptySyncSettings();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return emptySyncSettings();
      return {
        token: typeof parsed.token === 'string' ? parsed.token : '',
        gistId: typeof parsed.gistId === 'string' ? parsed.gistId : '',
        gistUrl: typeof parsed.gistUrl === 'string' ? parsed.gistUrl : '',
        login: typeof parsed.login === 'string' ? parsed.login : '',
        lastSyncAt: validTime(parsed.lastSyncAt) ? parsed.lastSyncAt : 0
      };
    } catch (error) {
      console.warn('Котоба: не удалось прочитать настройки облака.', error);
      return emptySyncSettings();
    }
  }

  function saveSyncSettings() {
    try {
      window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(state.sync));
    } catch (error) {
      console.warn('Котоба: не удалось сохранить настройки облака.', error);
      showToast('Не удалось сохранить настройки облака в браузере.', 'error');
    }
  }

  function saveCards(options = {}) {
    const { skipSync = false } = options;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        cards: state.cards,
        deleted: state.deleted
      }));
      if (!skipSync) scheduleCloudSync();
    } catch (error) {
      console.warn('Котоба: не удалось сохранить словарь.', error);
      const now = Date.now();
      if (now - lastStorageErrorAt > 5000) {
        lastStorageErrorAt = now;
        showToast('Не удалось сохранить изменения в браузере. Попробуйте экспортировать копию.', 'error');
      }
    }
  }

  // Scheduling

  function isDue(card, now = Date.now()) {
    return card.dueAt <= now;
  }

  function isNew(card) {
    return card.reviews === 0;
  }

  function isLearned(card) {
    return card.reviews > 0 && card.interval >= 21;
  }

  function statusOf(card, now = Date.now()) {
    if (card.reviews === 0) return 'new';
    if (card.dueAt <= now) return 'due';
    if (card.interval >= 21) return 'learned';
    return 'learning';
  }

  function sortByDue(a, b) {
    return a.dueAt - b.dueAt || a.createdAt - b.createdAt;
  }

  function getDueCards(now = Date.now()) {
    return state.cards.filter((card) => isDue(card, now)).sort(sortByDue);
  }

  function matchesFilter(card, filter, now = Date.now()) {
    switch (filter) {
      case 'due':
        return isDue(card, now);
      case 'new':
        return isNew(card);
      case 'learning':
        return card.reviews > 0 && card.interval < 21;
      case 'learned':
        return isLearned(card);
      case 'all':
      default:
        return true;
    }
  }

  function countsFor(cards, now = Date.now()) {
    return cards.reduce((counts, card) => {
      counts.all += 1;
      if (isDue(card, now)) counts.due += 1;
      if (isNew(card)) counts.new += 1;
      if (card.reviews > 0 && card.interval < 21) counts.learning += 1;
      if (isLearned(card)) counts.learned += 1;
      return counts;
    }, { all: 0, due: 0, new: 0, learning: 0, learned: 0 });
  }

  function scheduleCard(card, rating, now = Date.now()) {
    const next = { ...card };
    const previousInterval = Math.max(0, card.interval || 0);
    const ease = clamp(card.ease || 2.5, 1.3, 2.8);
    let interval = previousInterval;
    let nextEase = ease;

    if (rating === 'again') {
      interval = 0;
      nextEase = Math.max(1.3, round2(ease - 0.2));
      next.correct = card.correct;
      next.lapses = card.reviews > 0 ? card.lapses + 1 : card.lapses;
      next.dueAt = now + 10 * MINUTE;
    } else {
      if (rating === 'hard') {
        interval = previousInterval < 1 ? 1 : Math.max(previousInterval + 1, Math.round(previousInterval * 1.2));
        nextEase = Math.max(1.3, round2(ease - 0.15));
      } else if (rating === 'good') {
        interval = previousInterval < 1 ? 2 : Math.max(previousInterval + 1, Math.round(previousInterval * ease));
      } else {
        interval = previousInterval < 1 ? 5 : Math.max(previousInterval + 2, Math.round(previousInterval * ease * 1.35));
        nextEase = Math.min(2.8, round2(ease + 0.15));
      }
      interval = clamp(interval, 1, MAX_INTERVAL);
      next.correct = card.correct + 1;
      next.lapses = card.lapses;
      next.dueAt = now + interval * DAY;
    }

    next.interval = interval;
    next.ease = nextEase;
    next.reviews = card.reviews + 1;
    next.lastReviewedAt = now;
    next.lastRating = rating;
    next.updatedAt = now;
    return next;
  }

  function previewInterval(card, rating, now = Date.now()) {
    if (rating === 'again') return '10 мин';
    const nextCard = scheduleCard(card, rating, now);
    const days = Math.max(1, Math.round((nextCard.dueAt - now) / DAY));
    return formatDayCount(days);
  }

  // Rendering: today

  function dueDescription(cards, counts, now) {
    if (counts.all === 0) {
      return 'Добавьте первое слово — и оно сразу появится в карточках.';
    }
    if (counts.due === 0) {
      const nextDue = Math.min(...cards.map((card) => card.dueAt));
      return `На сегодня всё повторено. Следующее слово — ${formatDuePhrase(nextDue, now)}.`;
    }
    if (counts.due === 1) {
      return 'Одно слово ждёт повторения. Это займёт меньше минуты.';
    }
    const noun = plural(counts.due, 'слово', 'слова', 'слов');
    const verb = plural(counts.due, 'ждёт', 'ждут', 'ждут');
    return `${counts.due} ${noun} ${verb} повторения. Начнём?`;
  }

  function previewItemHTML(card, metaText) {
    return `
      <div class="preview-item">
        <span class="preview-item__jp" lang="ja" title="${h(card.japanese)}">${h(card.japanese)}</span>
        <span class="preview-item__translation" title="${h(card.translation)}">${h(card.translation)}</span>
        <span class="preview-item__meta">${h(metaText)}</span>
      </div>`;
  }

  function renderDuePreview(dueCards, now) {
    if (dueCards.length === 0) {
      const nextDue = Math.min(...state.cards.map((card) => card.dueAt));
      dom.duePreview.innerHTML = `
        <div class="panel-empty">
          <div class="panel-empty__art">${pixelArt('flower')}</div>
          <p>На сегодня всё</p>
          <span>Следующее слово — ${h(formatDuePhrase(nextDue, now))}.</span>
        </div>`;
      return;
    }
    dom.duePreview.innerHTML = dueCards
      .slice(0, 4)
      .map((card) => previewItemHTML(card, card.reviews === 0 ? 'новое' : 'сейчас'))
      .join('');
  }

  function renderRecent(now) {
    const recent = [...state.cards].sort((a, b) => b.createdAt - a.createdAt).slice(0, 4);
    dom.recentList.innerHTML = recent
      .map((card) => previewItemHTML(card, formatAddedPhrase(card.createdAt, now)))
      .join('');
  }

  function renderToday(now = Date.now()) {
    if (!dom.dueCount) return;
    const cards = state.cards;
    const counts = countsFor(cards, now);
    const dueCards = getDueCards(now);

    setText(dom.dueCount, counts.due);
    setText(dom.dueUnit, plural(counts.due, 'слово', 'слова', 'слов'));
    setText(dom.dueDescription, dueDescription(cards, counts, now));

    dom.navDueBadge.textContent = String(counts.due);
    dom.navDueBadge.hidden = counts.due === 0;
    dom.navTotalCount.textContent = String(counts.all);

    dom.statTotal.textContent = String(counts.all);
    dom.statNew.textContent = String(counts.new);
    dom.statLearned.textContent = String(counts.learned);

    if (counts.all === 0) {
      dom.heroPrimaryBtn.dataset.action = 'add';
      dom.heroPrimaryIcon.innerHTML = icon('plus');
      dom.heroPrimaryLabel.textContent = 'Добавить первое слово';
      dom.heroSecondaryBtn.hidden = false;
      dom.heroSecondaryBtn.dataset.action = 'samples';
      dom.heroSecondaryBtn.textContent = 'Загрузить примеры';
    } else if (counts.due > 0) {
      dom.heroPrimaryBtn.dataset.action = 'review-due';
      dom.heroPrimaryIcon.innerHTML = icon('play');
      dom.heroPrimaryLabel.textContent = 'Начать повторение';
      dom.heroSecondaryBtn.hidden = false;
      dom.heroSecondaryBtn.dataset.action = 'review-all';
      dom.heroSecondaryBtn.textContent = 'Повторить все';
    } else {
      dom.heroPrimaryBtn.dataset.action = 'review-all';
      dom.heroPrimaryIcon.innerHTML = icon('rotate');
      dom.heroPrimaryLabel.textContent = 'Повторить все слова';
      dom.heroSecondaryBtn.hidden = true;
    }

    dom.onboardingPanel.hidden = counts.all > 0;
    dom.todayColumns.hidden = counts.all === 0;
    if (counts.all === 0) {
      dom.duePreview.innerHTML = '';
      dom.recentList.innerHTML = '';
      syncDashboardWindows();
      return;
    }
    renderDuePreview(dueCards, now);
    renderRecent(now);
    syncDashboardWindows();
  }

  function renderWindowTray() {
    if (!dom.windowTray) return;
    const closedKeys = Object.keys(WINDOW_LABELS).filter((key) => state.closedWindows.has(key));
    dom.windowTray.innerHTML = '';
    closedKeys.forEach((key) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'window-tray__item';
      button.dataset.restoreWindow = key;
      button.textContent = WINDOW_LABELS[key];
      dom.windowTray.appendChild(button);
    });
    dom.windowTray.hidden = closedKeys.length === 0;
  }

  function syncDashboardWindows() {
    if (!dom.heroWindow) return;
    const total = state.cards.length;
    if (total > 0) state.closedWindows.delete('onboarding');
    else {
      state.closedWindows.delete('due');
      state.closedWindows.delete('recent');
    }

    dom.heroWindow.hidden = state.closedWindows.has('hero');
    dom.onboardingPanel.hidden = total > 0 || state.closedWindows.has('onboarding');
    const dueVisible = total > 0 && !state.closedWindows.has('due');
    const recentVisible = total > 0 && !state.closedWindows.has('recent');
    dom.duePanel.hidden = !dueVisible;
    dom.recentPanel.hidden = !recentVisible;
    dom.todayColumns.hidden = total === 0 || (!dueVisible && !recentVisible);
    dom.todayColumns.classList.toggle('is-single', dueVisible !== recentVisible);
    renderWindowTray();
  }

  function buildWindowControls() {
    dom.windowFrames.forEach((frame) => {
      const controls = frame.querySelector('[data-window-controls]');
      if (!controls) return;
      controls.innerHTML = '';
      [
        { action: 'min', label: 'Свернуть окно', title: 'Свернуть', className: 'win-btn--min' },
        { action: 'max', label: 'Развернуть окно', title: 'Развернуть', className: 'win-btn--max' },
        { action: 'close', label: 'Закрыть окно', title: 'Закрыть', className: 'win-btn--close' }
      ].forEach((definition) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `win-btn ${definition.className}`;
        button.dataset.windowAction = definition.action;
        button.setAttribute('aria-label', definition.label);
        button.title = definition.title;
        controls.appendChild(button);
      });
    });
  }

  function updateWindowControlLabels(frame) {
    const minimized = frame.classList.contains('is-minimized');
    const maximized = frame.classList.contains('is-maximized');
    const minButton = frame.querySelector('.win-btn--min');
    const maxButton = frame.querySelector('.win-btn--max');
    if (minButton) {
      minButton.setAttribute('aria-label', minimized ? 'Показать окно' : 'Свернуть окно');
      minButton.title = minimized ? 'Показать' : 'Свернуть';
      minButton.setAttribute('aria-pressed', String(minimized));
    }
    if (maxButton) {
      maxButton.setAttribute('aria-label', maximized ? 'Вернуть размер окна' : 'Развернуть окно');
      maxButton.title = maximized ? 'Свернуть в страницу' : 'Развернуть';
      maxButton.setAttribute('aria-pressed', String(maximized));
    }
  }

  function setWindowMaximized(frame, maximized) {
    if (maximized) {
      dom.windowFrames.forEach((other) => {
        if (other !== frame && other.classList.contains('is-maximized')) {
          other.classList.remove('is-maximized');
          updateWindowControlLabels(other);
        }
      });
      frame.classList.remove('is-minimized');
    }
    frame.classList.toggle('is-maximized', maximized);
    updateWindowControlLabels(frame);
    syncBodyLock();
  }

  function handleWindowAction(event) {
    const target = event.target instanceof Element ? event.target : null;
    const button = target ? target.closest('.win-btn') : null;
    if (!button) return;
    const frame = button.closest('[data-window]');
    if (!frame) return;
    const action = button.dataset.windowAction;

    if (action === 'min') {
      if (frame.classList.contains('is-maximized')) {
        frame.classList.remove('is-maximized');
        syncBodyLock();
      }
      const minimized = frame.classList.toggle('is-minimized');
      updateWindowControlLabels(frame);
      if (!minimized) {
        frame.scrollIntoView({
          block: 'nearest',
          behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
        });
      }
      return;
    }

    if (action === 'max') {
      setWindowMaximized(frame, !frame.classList.contains('is-maximized'));
      return;
    }

    if (action === 'close') {
      const key = frame.dataset.window;
      frame.classList.remove('is-maximized', 'is-minimized');
      updateWindowControlLabels(frame);
      if (key) {
        state.closedWindows.add(key);
        syncDashboardWindows();
      }
      syncBodyLock();
      window.requestAnimationFrame(() => {
        const restoreButton = dom.windowTray.querySelector(`[data-restore-window="${key}"]`);
        if (!restoreButton) return;
        restoreButton.focus({ preventScroll: true });
        restoreButton.scrollIntoView({
          block: 'nearest',
          behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
        });
      });
    }
  }

  function restoreWindow(key) {
    if (!state.closedWindows.has(key)) return;
    state.closedWindows.delete(key);
    syncDashboardWindows();
    const frame = dom.windowFrames.find((item) => item.dataset.window === key);
    if (!frame) return;
    const control = frame.querySelector('.win-btn--min');
    if (control) control.focus({ preventScroll: true });
    frame.scrollIntoView({
      block: 'nearest',
      behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
    });
  }

  // Rendering: dictionary

  function sortCards(cards) {
    const sorted = [...cards];
    switch (state.sort) {
      case 'japanese':
        return sorted.sort((a, b) => collatorJa.compare(a.japanese, b.japanese) || collatorRu.compare(a.translation, b.translation));
      case 'translation':
        return sorted.sort((a, b) => collatorRu.compare(a.translation, b.translation) || collatorJa.compare(a.japanese, b.japanese));
      case 'due':
        return sorted.sort(sortByDue);
      case 'new':
      default:
        return sorted.sort((a, b) => b.createdAt - a.createdAt || collatorJa.compare(a.japanese, b.japanese));
    }
  }

  function wordTiming(card, now) {
    if (card.reviews === 0) return 'ещё не повторялось';
    if (card.dueAt <= now) {
      return card.interval >= 1 ? `интервал ${formatDayCount(Math.round(card.interval))}` : 'повторить ещё раз';
    }
    return formatDuePhrase(card.dueAt, now);
  }

  function wordRowHTML(card, now) {
    const status = statusOf(card, now);
    const meta = STATUS_META[status];
    return `
      <article class="word-row word-row--${status}" role="listitem" data-id="${h(card.id)}">
        <div class="word-row__jp">
          <span class="word-row__word" lang="ja">${h(card.japanese)}</span>
          ${card.reading ? `<span class="word-row__reading" lang="ja">${h(card.reading)}</span>` : ''}
        </div>
        <div class="word-row__meaning">
          <p class="word-row__translation">${h(card.translation)}</p>
          ${card.example ? `<p class="word-row__example" title="${h(card.example.replace(/\s+/g, ' '))}">${h(card.example)}</p>` : ''}
        </div>
        <div class="word-row__meta">
          <span class="status-pill status-pill--${status}">${meta.label}</span>
          <span class="word-row__due">${h(wordTiming(card, now))}</span>
        </div>
        <div class="word-row__actions">
          <button class="icon-button" type="button" data-action="edit" data-id="${h(card.id)}" aria-label="Редактировать слово ${h(card.japanese)}" title="Редактировать">
            ${icon('pencil')}
          </button>
          <button class="icon-button icon-button--danger" type="button" data-action="delete" data-id="${h(card.id)}" aria-label="Удалить слово ${h(card.japanese)}" title="Удалить">
            ${icon('trash')}
          </button>
        </div>
      </article>`;
  }

  function renderDictionaryEmpty(storeIsEmpty) {
    if (storeIsEmpty) {
      dom.dictionaryEmpty.innerHTML = `
        <div class="empty-state__art">${pixelArt('folder')}</div>
        <h2>Тут пока пусто</h2>
        <p>Запишите первое японское слово, которое хотите запомнить. Можно добавить чтение и пример — так карточка будет полезнее.</p>
        <div class="empty-state__actions">
          <button class="button button--primary js-add-word" type="button">${icon('plus')}Добавить слово</button>
          <button class="button button--ghost" type="button" data-empty-action="samples">Загрузить примеры</button>
        </div>`;
      return;
    }
    dom.dictionaryEmpty.innerHTML = `
      <div class="empty-state__art">${pixelArt('folder')}</div>
      <h2>Ничего не найдено</h2>
      <p>Попробуйте изменить запрос или сбросить фильтр — возможно, слово записано немного иначе.</p>
      <div class="empty-state__actions">
        <button class="button button--ghost" type="button" data-empty-action="reset">Сбросить поиск и фильтр</button>
      </div>`;
  }

  function renderDictionary(now = Date.now()) {
    if (!dom.dictionaryList) return;
    const counts = countsFor(state.cards, now);
    dom.filterCounts.forEach((element) => {
      element.textContent = String(counts[element.dataset.filterCount] ?? 0);
    });
    dom.filterButtons.forEach((button) => {
      const active = button.dataset.filter === state.filter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    dom.dictSubtitle.textContent = counts.all === 0
      ? 'Здесь появятся слова, которые вы изучаете.'
      : (counts.due === 0
        ? `${wordCount(counts.all)} · всё повторено`
        : `${wordCount(counts.all)} · ждут повторения: ${counts.due}`);

    const query = normalizeSearch(state.search);
    let visible = state.cards.filter((card) => matchesFilter(card, state.filter, now));
    if (query) {
      visible = visible.filter((card) => [card.japanese, card.reading, card.translation, card.example]
        .some((value) => normalizeSearch(value).includes(query)));
    }
    visible = sortCards(visible);

    dom.clearSearchBtn.hidden = state.search.length === 0;
    dom.resultCount.textContent = counts.all === 0
      ? ''
      : (visible.length === 0 ? 'Ничего не найдено' : `Показано: ${visible.length}`);

    const hasVisible = visible.length > 0;
    dom.dictionaryList.hidden = !hasVisible;
    dom.dictionaryEmpty.hidden = hasVisible;

    if (hasVisible) {
      dom.dictionaryEmpty.innerHTML = '';
      dom.dictionaryList.innerHTML = visible.map((card) => wordRowHTML(card, now)).join('');
    } else {
      dom.dictionaryList.innerHTML = '';
      renderDictionaryEmpty(counts.all === 0);
    }
  }

  function renderAll(now = Date.now()) {
    renderToday(now);
    renderDictionary(now);
  }

  function switchView(view, options = {}) {
    const { focusMain = true } = options;
    const nextView = view === 'dictionary' ? 'dictionary' : 'today';
    dom.windowFrames.forEach((frame) => {
      if (frame.classList.contains('is-maximized')) {
        frame.classList.remove('is-maximized');
        updateWindowControlLabels(frame);
      }
    });
    syncBodyLock();
    state.view = nextView;
    dom.views.forEach((panel) => {
      panel.hidden = panel.dataset.viewPanel !== nextView;
    });
    dom.navItems.forEach((button) => {
      const active = button.dataset.nav === nextView;
      button.classList.toggle('is-active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    if (nextView === 'today') renderToday();
    else renderDictionary();
    if (focusMain) {
      window.scrollTo(0, 0);
      dom.main.focus({ preventScroll: true });
    }
  }

  // Word dialog

  function setFieldError(input, errorElement, message) {
    input.closest('.field')?.classList.add('has-error');
    input.setAttribute('aria-invalid', 'true');
    errorElement.textContent = message;
  }

  function clearFieldError(input, errorElement) {
    input.closest('.field')?.classList.remove('has-error');
    input.removeAttribute('aria-invalid');
    errorElement.textContent = '';
  }

  function clearWordErrors() {
    clearFieldError(dom.japanese, dom.japaneseError);
    clearFieldError(dom.translation, dom.translationError);
    dom.wordFormError.hidden = true;
    dom.wordFormError.textContent = '';
  }

  function resetDictionaryFilters() {
    state.filter = 'all';
    state.search = '';
    if (dom.searchInput) dom.searchInput.value = '';
  }

  function openWordDialog(card = null) {
    state.editingId = card ? card.id : null;
    dom.wordForm.reset();
    clearWordErrors();

    if (card) {
      dom.wordDialogEyebrow.textContent = 'Редактирование';
      dom.wordDialogTitle.textContent = 'Редактировать слово';
      dom.wordSubmitBtn.textContent = 'Сохранить изменения';
      dom.japanese.value = card.japanese;
      dom.reading.value = card.reading;
      dom.translation.value = card.translation;
      dom.example.value = card.example;
    } else {
      dom.wordDialogEyebrow.textContent = 'Словарь';
      dom.wordDialogTitle.textContent = 'Новое слово';
      dom.wordSubmitBtn.textContent = 'Добавить слово';
    }

    if (!dom.wordDialog.open) dom.wordDialog.showModal();
    syncBodyLock();
    window.requestAnimationFrame(() => {
      dom.japanese.focus({ preventScroll: true });
      const length = dom.japanese.value.length;
      if (typeof dom.japanese.setSelectionRange === 'function') {
        dom.japanese.setSelectionRange(length, length);
      }
    });
  }

  function handleWordSubmit(event) {
    event.preventDefault();
    clearWordErrors();

    const japanese = cleanLine(dom.japanese.value, 80);
    const translation = cleanLine(dom.translation.value, 240);
    const reading = cleanLine(dom.reading.value, 120);
    const example = cleanMultiline(dom.example.value, 600);
    let firstInvalid = null;

    if (!japanese) {
      setFieldError(dom.japanese, dom.japaneseError, 'Введите слово на японском.');
      firstInvalid = dom.japanese;
    }
    if (!translation) {
      setFieldError(dom.translation, dom.translationError, 'Введите перевод слова.');
      if (!firstInvalid) firstInvalid = dom.translation;
    }
    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    const duplicate = state.cards.find((item) => item.id !== state.editingId
      && normalizeForCompare(item.japanese) === normalizeForCompare(japanese)
      && normalizeForCompare(item.translation) === normalizeForCompare(translation));
    if (duplicate) {
      dom.wordFormError.textContent = 'Такое слово с таким переводом уже есть в словаре. Измените перевод или отредактируйте существующую запись.';
      dom.wordFormError.hidden = false;
      dom.translation.focus();
      return;
    }

    const now = Date.now();
    if (state.editingId) {
      const target = state.cards.find((item) => item.id === state.editingId);
      if (!target) {
        dom.wordDialog.close();
        showToast('Слово не найдено', 'error');
        return;
      }
      target.japanese = japanese;
      target.reading = reading;
      target.translation = translation;
      target.example = example;
      target.updatedAt = now;
      saveCards();
      dom.wordDialog.close();
      renderAll(now);
      showToast('Изменения сохранены');
      return;
    }

    state.cards.push({
      id: createId(),
      japanese,
      reading,
      translation,
      example,
      createdAt: now,
      updatedAt: now,
      dueAt: now,
      interval: 0,
      ease: 2.5,
      reviews: 0,
      lapses: 0,
      correct: 0,
      lastReviewedAt: null,
      lastRating: null
    });
    resetDictionaryFilters();
    saveCards();
    dom.wordDialog.close();
    renderAll(now);
    showToast('Слово добавлено — можно повторять');
  }

  function openDeleteDialog(id) {
    const card = state.cards.find((item) => item.id === id);
    if (!card) return;
    state.deletingId = id;
    dom.deleteWordName.textContent = `«${card.japanese}»`;
    if (!dom.deleteDialog.open) dom.deleteDialog.showModal();
    syncBodyLock();
    window.requestAnimationFrame(() => dom.deleteCancelBtn.focus({ preventScroll: true }));
  }

  function handleDeleteConfirm() {
    if (!state.deletingId) return;
    const card = state.cards.find((item) => item.id === state.deletingId);
    const now = Date.now();
    state.cards = state.cards.filter((item) => item.id !== state.deletingId);
    if (card) state.deleted[card.id] = now;
    saveCards();
    dom.deleteDialog.close();
    renderAll();
    showToast(card ? `Слово «${card.japanese}» удалено` : 'Слово удалено');
  }

  // Examples and import / export

  function addExamples() {
    const now = Date.now();
    let added = 0;
    SAMPLE_WORDS.forEach((sample, index) => {
      const exists = state.cards.some((card) => normalizeForCompare(card.japanese) === normalizeForCompare(sample.japanese)
        && normalizeForCompare(card.translation) === normalizeForCompare(sample.translation));
      if (exists) return;
      state.cards.push({
        ...sample,
        id: createId(),
        createdAt: now + index,
        updatedAt: now + index,
        dueAt: now,
        interval: 0,
        ease: 2.5,
        reviews: 0,
        lapses: 0,
        correct: 0,
        lastReviewedAt: null,
        lastRating: null
      });
      added += 1;
    });
    if (added === 0) {
      showToast('Примеры уже есть в словаре');
      return;
    }
    resetDictionaryFilters();
    saveCards();
    renderAll(now);
    showToast(`Добавлено ${wordCount(added)} для тренировки`);
  }

  function exportCards() {
    if (state.cards.length === 0) {
      showToast('В словаре пока нет слов для экспорта');
      return;
    }
    const payload = {
      app: 'kotoba',
      version: 1,
      exportedAt: new Date().toISOString(),
      cards: state.cards,
      deleted: state.deleted
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kotoba-backup-${dateStamp()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Экспортировано ${wordCount(state.cards.length)}`);
  }

  async function handleImportFile(event) {
    const input = event.currentTarget;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast('Файл слишком большой: копия словаря должна быть меньше 2 МБ.', 'error');
      return;
    }

    try {
      const data = JSON.parse(await file.text());
      const rawCards = Array.isArray(data) ? data : (data && Array.isArray(data.cards) ? data.cards : null);
      if (!rawCards) {
        showToast('Не удалось прочитать файл: это не копия словаря Котобы.', 'error');
        return;
      }
      const incomingDeleted = !Array.isArray(data) && data ? normalizeDeleted(data.deleted) : {};

      const now = Date.now();
      let added = 0;
      let updated = 0;
      let skipped = 0;

      rawCards.slice(0, 5000).forEach((raw) => {
        const incoming = normalizeCard(raw, now);
        if (!incoming) {
          skipped += 1;
          return;
        }
        const byId = state.cards.find((card) => card.id === incoming.id);
        if (byId) {
          if (syncCardStamp(incoming) >= syncCardStamp(byId)) {
            Object.assign(byId, incoming);
            if (state.deleted[incoming.id] && syncCardStamp(incoming) > state.deleted[incoming.id]) {
              delete state.deleted[incoming.id];
            }
            updated += 1;
          } else {
            skipped += 1;
          }
          return;
        }
        const duplicate = state.cards.some((card) => normalizeForCompare(card.japanese) === normalizeForCompare(incoming.japanese)
          && normalizeForCompare(card.translation) === normalizeForCompare(incoming.translation));
        if (duplicate) {
          skipped += 1;
          return;
        }
        state.cards.push(incoming);
        added += 1;
      });

      Object.entries(incomingDeleted).forEach(([id, timestamp]) => {
        if (!state.deleted[id] || timestamp > state.deleted[id]) state.deleted[id] = timestamp;
      });
      state.cards = state.cards.filter((card) => {
        const deletedAt = state.deleted[card.id];
        if (!deletedAt) return true;
        if (deletedAt >= syncCardStamp(card)) return false;
        delete state.deleted[card.id];
        return true;
      });

      if (added > 0 || updated > 0) {
        resetDictionaryFilters();
        saveCards();
        renderAll(now);
      }
      if (added + updated === 0) {
        showToast(skipped > 0 ? `Импорт завершён: новых слов нет, пропущено ${skipped}.` : 'В файле нет слов для импорта.');
      } else {
        const parts = [`добавлено ${added}`, `обновлено ${updated}`];
        if (skipped > 0) parts.push(`пропущено ${skipped}`);
        showToast(`Импорт завершён: ${parts.join(', ')}.`);
      }
    } catch (error) {
      console.warn('Котоба: не удалось импортировать файл.', error);
      showToast('Не удалось прочитать файл. Убедитесь, что это JSON-копия словаря.', 'error');
    }
  }

  // Review

  function openModeDialog(ids, options = {}) {
    const uniqueIds = [];
    const seen = new Set();
    ids.forEach((id) => {
      if (seen.has(id)) return;
      const card = state.cards.find((item) => item.id === id);
      if (!card) return;
      seen.add(id);
      uniqueIds.push(id);
    });
    if (uniqueIds.length === 0) {
      showToast('В словаре пока нет слов для повторения');
      return;
    }

    state.pendingReview = {
      ids: uniqueIds,
      mode: options.mode === 'practice' ? 'practice' : 'due',
      context: options.context || ''
    };
    const prefix = state.pendingReview.context ? `${state.pendingReview.context}: ` : '';
    dom.modeDialogSubtitle.textContent = `${prefix}${wordCount(uniqueIds.length)}. Выберите, как удобнее проверить.`;
    if (!dom.modeDialog.open) dom.modeDialog.showModal();
    syncBodyLock();
    window.requestAnimationFrame(() => {
      const first = dom.modeDialog.querySelector('.mode-option');
      if (first) first.focus({ preventScroll: true });
    });
  }

  function handleModePick(button) {
    const pending = state.pendingReview;
    if (!pending) return;
    const quizMode = REVIEW_MODES.includes(button.dataset.reviewMode) ? button.dataset.reviewMode : 'cards';
    const ids = [...pending.ids];
    const mode = pending.mode;
    dom.modeDialog.close('picked');
    startReview(ids, mode, quizMode);
  }

  function startReview(ids, mode = 'due', quizMode = 'cards') {
    const now = Date.now();
    const seen = new Set();
    const cards = [];
    ids.forEach((id) => {
      if (seen.has(id)) return;
      const card = state.cards.find((item) => item.id === id);
      if (!card) return;
      seen.add(id);
      cards.push(card);
    });
    if (cards.length === 0) {
      showToast('В словаре пока нет слов для повторения');
      return;
    }
    cards.sort(sortByDue);
    const nextQuizMode = REVIEW_MODES.includes(quizMode) ? quizMode : 'cards';

    state.review = {
      queue: cards.map((card) => card.id),
      initialIds: cards.map((card) => card.id),
      totalUnique: cards.length,
      doneIds: new Set(),
      results: { again: 0, hard: 0, good: 0, easy: 0 },
      revealed: false,
      currentId: null,
      startedAt: now,
      mode,
      quizMode: nextQuizMode,
      choice: null,
      typing: null
    };

    dom.reviewStage.hidden = false;
    dom.reviewDone.hidden = true;
    dom.reviewEyebrow.textContent = mode === 'practice' ? 'Тренировка' : 'Повторение';
    dom.reviewTitle.textContent = REVIEW_MODE_TITLES[nextQuizMode];
    dom.reviewDialog.scrollTop = 0;
    if (!dom.reviewDialog.open) dom.reviewDialog.showModal();
    syncBodyLock();
    showNextReviewCard();
  }

  function showNextReviewCard() {
    const review = state.review;
    if (!review) return;
    while (review.queue.length > 0) {
      const id = review.queue.shift();
      const card = state.cards.find((item) => item.id === id);
      if (!card) continue;
      review.currentId = id;
      renderReviewTask(card, review);
      updateReviewProgress();
      return;
    }
    finishReview();
  }

  function resetReviewPanels() {
    dom.flashcardWrap.hidden = true;
    dom.ratingPanel.hidden = true;
    dom.choicePanel.hidden = true;
    dom.typingPanel.hidden = true;
    dom.choiceFeedback.hidden = true;
    dom.typingFeedback.hidden = true;
  }

  function renderReviewTask(card, review) {
    review.revealed = false;
    review.choice = null;
    review.typing = null;
    resetReviewPanels();
    if (review.quizMode === 'choice') renderChoiceTask(card, review);
    else if (review.quizMode === 'type-ja' || review.quizMode === 'type-ru') renderTypingTask(card, review);
    else renderCardsTask(card, review);
  }

  function renderCardsTask(card, review) {
    dom.flashcardWrap.hidden = false;
    dom.flipCardBtn.classList.add('is-resetting');
    dom.flipCardBtn.setAttribute('aria-expanded', 'false');
    dom.flipCardBtn.setAttribute('aria-label', 'Показать перевод');
    dom.cardFront.setAttribute('aria-hidden', 'false');
    dom.cardBack.setAttribute('aria-hidden', 'true');
    dom.cardBack.scrollTop = 0;
    dom.ratingPanel.hidden = true;

    dom.cardJapanese.textContent = card.japanese;
    const jpLength = Array.from(card.japanese).length;
    const jpSizeClass = jpLength > 42
      ? ' is-extreme-long'
      : (jpLength > 20 ? ' is-very-long' : (jpLength > 10 ? ' is-long' : ''));
    dom.cardJapanese.className = `flashcard__word${jpSizeClass}`;

    dom.cardTranslation.textContent = card.translation;
    dom.cardTranslation.className = `flashcard__translation${card.translation.length > 46 ? ' is-long' : ''}`;

    if (card.reading) {
      dom.cardReading.textContent = card.reading;
      dom.cardReadingRow.hidden = false;
    } else {
      dom.cardReading.textContent = '';
      dom.cardReadingRow.hidden = true;
    }

    if (card.example) {
      dom.cardExample.textContent = card.example;
      dom.cardExample.hidden = false;
    } else {
      dom.cardExample.textContent = '';
      dom.cardExample.hidden = true;
    }

    const now = Date.now();
    RATINGS.forEach((rating) => {
      dom.ratingIntervals[rating].textContent = previewInterval(card, rating, now);
    });

    void dom.flipCardBtn.offsetWidth;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => dom.flipCardBtn.classList.remove('is-resetting'));
    });

    dom.flashcardWrap.classList.remove('is-entering');
    void dom.flashcardWrap.offsetWidth;
    dom.flashcardWrap.classList.add('is-entering');

    dom.flipCardBtn.focus({ preventScroll: true });
  }

  function renderChoiceTask(card, review) {
    review.choice = {
      options: buildChoiceOptions(card, state.cards),
      answered: false,
      selectedIndex: null
    };

    dom.choicePrompt.textContent = card.japanese;
    dom.choicePrompt.className = jpPromptClass('quiz-prompt', card.japanese);
    if (card.reading) {
      dom.choiceReading.textContent = card.reading;
      dom.choiceReading.hidden = false;
    } else {
      dom.choiceReading.textContent = '';
      dom.choiceReading.hidden = true;
    }

    dom.choiceOptions.innerHTML = '';
    review.choice.options.forEach((option, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice-option';
      button.dataset.choiceIndex = String(index);

      const key = document.createElement('span');
      key.className = 'choice-option__key';
      key.setAttribute('aria-hidden', 'true');
      key.textContent = String(index + 1);

      const text = document.createElement('span');
      text.className = 'choice-option__text';
      text.textContent = option.text;

      const mark = document.createElement('span');
      mark.className = 'choice-option__mark';
      mark.setAttribute('aria-hidden', 'true');

      button.append(key, text, mark);
      dom.choiceOptions.appendChild(button);
    });

    dom.choiceHint.hidden = false;
    dom.choiceFeedback.hidden = true;
    dom.choiceFeedback.classList.remove('is-correct', 'is-wrong');
    dom.choicePanel.hidden = false;

    window.requestAnimationFrame(() => {
      const firstOption = dom.choiceOptions.querySelector('.choice-option');
      if (firstOption) firstOption.focus({ preventScroll: true });
    });
  }

  function renderTypingTask(card, review) {
    const japaneseAnswer = review.quizMode === 'type-ja';
    review.typing = { answered: false };

    dom.typingBar.className = `flashcard__bar ${japaneseAnswer ? 'flashcard__bar--sky' : 'flashcard__bar--mint'}`;
    dom.typingBarLabel.textContent = japaneseAnswer ? 'перевод → японский' : 'японский → перевод';

    if (japaneseAnswer) {
      dom.typingKicker.textContent = 'перевод';
      dom.typingPrompt.textContent = card.translation;
      dom.typingPrompt.className = ruPromptClass('quiz-prompt', card.translation);
      dom.typingPrompt.setAttribute('lang', 'ru');
      dom.typingSubprompt.textContent = '';
      dom.typingSubprompt.hidden = true;
      dom.typingInput.setAttribute('lang', 'ja');
      dom.typingInput.placeholder = 'напишите по-японски';
      dom.typingInput.classList.add('typing-input--jp');
      dom.typingLabel.textContent = 'Ответ на японском';
    } else {
      dom.typingKicker.textContent = 'японское слово';
      dom.typingPrompt.textContent = card.japanese;
      dom.typingPrompt.className = jpPromptClass('quiz-prompt', card.japanese);
      dom.typingPrompt.setAttribute('lang', 'ja');
      if (card.reading) {
        dom.typingSubprompt.textContent = card.reading;
        dom.typingSubprompt.hidden = false;
      } else {
        dom.typingSubprompt.textContent = '';
        dom.typingSubprompt.hidden = true;
      }
      dom.typingInput.setAttribute('lang', 'ru');
      dom.typingInput.placeholder = 'напишите перевод';
      dom.typingInput.classList.remove('typing-input--jp');
      dom.typingLabel.textContent = 'Перевод по-русски';
    }

    dom.typingInput.value = '';
    dom.typingInput.disabled = false;
    dom.typingSubmitBtn.disabled = false;
    dom.typingSkipBtn.disabled = false;
    clearTypingError();
    dom.typingForm.hidden = false;
    dom.typingFeedback.hidden = true;
    dom.typingFeedback.classList.remove('is-correct', 'is-wrong');
    dom.typingPanel.hidden = false;

    window.requestAnimationFrame(() => dom.typingInput.focus({ preventScroll: true }));
  }

  function updateReviewProgress() {
    const review = state.review;
    if (!review) return;
    const done = review.doneIds.size;
    const total = review.totalUnique;
    const ratio = total > 0 ? done / total : 0;
    dom.reviewProgressBar.style.transform = `scaleX(${ratio})`;
    dom.reviewProgress.setAttribute('aria-valuemax', String(total));
    dom.reviewProgress.setAttribute('aria-valuenow', String(done));
    dom.reviewProgress.setAttribute('aria-valuetext', `Пройдено ${done} из ${total}`);
    dom.reviewProgressLabel.textContent = `Пройдено ${done} из ${total}`;
  }

  function setReviewRevealed(revealed) {
    const review = state.review;
    if (!review || !review.currentId) return;
    review.revealed = revealed;
    dom.flipCardBtn.setAttribute('aria-expanded', String(revealed));
    dom.flipCardBtn.setAttribute('aria-label', revealed ? 'Скрыть перевод' : 'Показать перевод');
    dom.cardFront.setAttribute('aria-hidden', String(revealed));
    dom.cardBack.setAttribute('aria-hidden', String(!revealed));
    dom.ratingPanel.hidden = !revealed;
    if (revealed) {
      dom.cardBack.scrollTop = 0;
      window.requestAnimationFrame(() => {
        dom.ratingPanel.scrollIntoView({
          block: 'nearest',
          behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
        });
      });
    }
  }

  function toggleReviewReveal() {
    const review = state.review;
    if (!review || !review.currentId) return;
    setReviewRevealed(!review.revealed);
  }

  function rateCurrent(rating) {
    const review = state.review;
    if (!review || !review.currentId || !review.revealed) return;
    if (!RATINGS.includes(rating)) return;

    const now = Date.now();
    const index = state.cards.findIndex((card) => card.id === review.currentId);
    if (index === -1) {
      review.queue = review.queue.filter((id) => id !== review.currentId);
      review.currentId = null;
      showNextReviewCard();
      return;
    }

    const updated = scheduleCard(state.cards[index], rating, now);
    state.cards[index] = updated;
    saveCards();

    review.results[rating] += 1;
    if (rating === 'again') {
      review.queue.push(updated.id);
    } else {
      review.doneIds.add(updated.id);
    }
    showNextReviewCard();
  }

  function applyAutoGrade(card, correct, now = Date.now()) {
    const review = state.review;
    if (!review) return;
    const index = state.cards.findIndex((item) => item.id === card.id);
    if (index === -1) return;

    const rating = correct ? 'good' : 'again';
    const updated = scheduleCard(state.cards[index], rating, now);
    state.cards[index] = updated;
    saveCards();

    review.results[rating] += 1;
    if (correct) review.doneIds.add(updated.id);
    else review.queue.push(updated.id);
    updateReviewProgress();
  }

  function selectChoice(index) {
    const review = state.review;
    if (!review || review.quizMode !== 'choice' || !review.choice || review.choice.answered) return;
    const choice = review.choice;
    if (index < 0 || index >= choice.options.length) return;
    const card = state.cards.find((item) => item.id === review.currentId);
    if (!card) return;

    choice.answered = true;
    choice.selectedIndex = index;
    const selected = choice.options[index];
    const correct = Boolean(selected.correct);

    Array.from(dom.choiceOptions.querySelectorAll('.choice-option')).forEach((button, buttonIndex) => {
      const option = choice.options[buttonIndex];
      button.disabled = true;
      button.classList.toggle('is-correct', Boolean(option.correct));
      button.classList.toggle('is-wrong', buttonIndex === index && !correct);
      const mark = button.querySelector('.choice-option__mark');
      if (mark) mark.textContent = option.correct ? '✓' : (buttonIndex === index ? '×' : '');
    });

    dom.choiceHint.hidden = true;
    dom.choiceFeedback.classList.toggle('is-correct', correct);
    dom.choiceFeedback.classList.toggle('is-wrong', !correct);
    dom.choiceFeedbackStatus.textContent = correct ? 'Верно!' : 'Почти!';
    const japaneseLine = `${card.japanese}${card.reading ? ` (${card.reading})` : ''}`;
    dom.choiceFeedbackAnswer.textContent = correct
      ? `${japaneseLine} — ${card.translation}`
      : `Правильный ответ: ${card.translation} (${japaneseLine})`;
    dom.choiceFeedback.hidden = false;

    applyAutoGrade(card, correct);
    window.requestAnimationFrame(() => {
      dom.choiceFeedback.scrollIntoView({
        block: 'nearest',
        behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
      });
      dom.choiceNextBtn.focus({ preventScroll: true });
    });
  }

  function handleChoiceNext() {
    const review = state.review;
    if (!review || review.quizMode !== 'choice' || !review.choice || !review.choice.answered) return;
    showNextReviewCard();
  }

  function clearTypingError() {
    dom.typingError.textContent = '';
    dom.typingInput.classList.remove('has-error');
    dom.typingInput.removeAttribute('aria-invalid');
  }

  function resolveTypingAnswer(correct) {
    const review = state.review;
    if (!review || !review.typing || review.typing.answered) return;
    const card = state.cards.find((item) => item.id === review.currentId);
    if (!card) return;

    review.typing.answered = true;
    dom.typingInput.disabled = true;
    dom.typingSubmitBtn.disabled = true;
    dom.typingSkipBtn.disabled = true;
    dom.typingForm.hidden = true;
    clearTypingError();

    const japaneseLine = `${card.japanese}${card.reading ? ` (${card.reading})` : ''}`;
    const answerLine = review.quizMode === 'type-ja'
      ? `${japaneseLine} — ${card.translation}`
      : `${card.translation} — ${japaneseLine}`;
    dom.typingFeedback.classList.toggle('is-correct', correct);
    dom.typingFeedback.classList.toggle('is-wrong', !correct);
    dom.typingFeedbackStatus.textContent = correct ? 'Верно!' : 'Почти!';
    dom.typingFeedbackAnswer.textContent = `${correct ? '' : 'Правильный ответ: '}${answerLine}`;
    dom.typingFeedback.hidden = false;

    applyAutoGrade(card, correct);
    window.requestAnimationFrame(() => {
      dom.typingFeedback.scrollIntoView({
        block: 'nearest',
        behavior: prefersReducedMotion.matches ? 'auto' : 'smooth'
      });
      dom.typingNextBtn.focus({ preventScroll: true });
    });
  }

  function handleTypingSubmit(event) {
    event.preventDefault();
    const review = state.review;
    if (!review || (review.quizMode !== 'type-ja' && review.quizMode !== 'type-ru')) return;
    if (!review.typing || review.typing.answered) return;
    const card = state.cards.find((item) => item.id === review.currentId);
    if (!card) return;

    const value = dom.typingInput.value;
    const russian = review.quizMode === 'type-ru';
    if (!normalizeTyped(value, russian)) {
      dom.typingError.textContent = russian
        ? 'Напишите перевод по-русски или нажмите «Не знаю».'
        : 'Напишите ответ по-японски или нажмите «Не знаю».';
      dom.typingInput.classList.add('has-error');
      dom.typingInput.setAttribute('aria-invalid', 'true');
      dom.typingInput.focus();
      return;
    }
    clearTypingError();
    resolveTypingAnswer(checkTypedAnswer(card, review.quizMode, value));
  }

  function handleTypingSkip() {
    const review = state.review;
    if (!review || !review.typing || review.typing.answered) return;
    resolveTypingAnswer(false);
  }

  function handleTypingNext() {
    const review = state.review;
    if (!review || !review.typing || !review.typing.answered) return;
    showNextReviewCard();
  }

  function finishReview() {
    const review = state.review;
    if (!review) return;
    review.currentId = null;
    review.revealed = false;
    updateReviewProgress();
    dom.reviewStage.hidden = true;
    dom.reviewDone.hidden = false;

    const results = review.results;
    const hasStumbles = results.again > 0;
    const duration = formatSessionDuration(Date.now() - review.startedAt);
    dom.summaryTitle.textContent = 'Готово!';
    dom.summaryText.textContent = `Вы повторили ${wordCount(review.totalUnique)} за ${duration}.${hasStumbles ? ' Слова, где было трудно, встретились ещё раз.' : ''}`;
    dom.summaryStats.innerHTML = RATINGS.map((rating) => `
      <div class="summary-stat summary-stat--${rating}${results[rating] === 0 ? ' is-zero' : ''}">
        <span class="summary-stat__value">${results[rating]}</span>
        <span class="summary-stat__label">${RATING_LABELS[rating]}</span>
      </div>`).join('');

    window.requestAnimationFrame(() => dom.summaryDoneBtn.focus({ preventScroll: true }));
  }

  function handleSummaryAgain() {
    const review = state.review;
    if (!review) return;
    startReview([...review.initialIds], review.mode, review.quizMode);
  }

  function handleSummaryMode() {
    const review = state.review;
    if (!review) return;
    const ids = [...review.initialIds];
    const mode = review.mode;
    dom.reviewDialog.close('mode');
    openModeDialog(ids, { mode, context: 'Те же слова' });
  }

  function speakJapanese(text) {
    if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
      showToast('Озвучка не поддерживается этим браузером', 'error');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.lang = 'ja-JP';
      utterance.rate = 0.85;
      window.speechSynthesis.speak(utterance);
    } catch (error) {
      console.warn('Котоба: не удалось воспроизвести озвучку.', error);
      showToast('Не удалось воспроизвести озвучку', 'error');
    }
  }

  function handleSpeak() {
    const review = state.review;
    if (!review || !review.currentId) return;
    const card = state.cards.find((item) => item.id === review.currentId);
    if (card) speakJapanese(card.japanese);
  }

  // Cloud sync — private GitHub Gist

  function syncCardStamp(card) {
    return Math.max(Number(card.updatedAt) || 0, Number(card.lastReviewedAt) || 0, Number(card.createdAt) || 0);
  }

  function emptySyncState() {
    return { cards: [], deleted: {} };
  }

  function normalizeSyncState(raw, now = Date.now()) {
    const cards = [];
    const seen = new Set();
    const list = raw && Array.isArray(raw.cards) ? raw.cards : [];
    list.forEach((item) => {
      const card = normalizeCard(item, now);
      if (!card || seen.has(card.id)) return;
      seen.add(card.id);
      cards.push(card);
    });
    const deleted = raw ? normalizeDeleted(raw.deleted) : {};
    const liveCards = [];
    cards.forEach((card) => {
      const deletedAt = deleted[card.id];
      if (deletedAt && deletedAt >= syncCardStamp(card)) return;
      if (deletedAt) delete deleted[card.id];
      liveCards.push(card);
    });
    return { cards: liveCards, deleted };
  }

  function localSyncState() {
    return {
      cards: state.cards.map((card) => ({ ...card })),
      deleted: { ...state.deleted }
    };
  }

  function mergeSyncStates(localState, remoteState) {
    const cards = new Map();
    const deleted = {};
    [localState, remoteState].forEach((syncState) => {
      (syncState.cards || []).forEach((card) => {
        const previous = cards.get(card.id);
        if (!previous || syncCardStamp(card) > syncCardStamp(previous)) {
          cards.set(card.id, { ...card });
        }
      });
      Object.entries(syncState.deleted || {}).forEach(([id, timestamp]) => {
        if (validTime(timestamp) && (!deleted[id] || timestamp > deleted[id])) {
          deleted[id] = timestamp;
        }
      });
    });
    cards.forEach((card, id) => {
      const deletedAt = deleted[id];
      if (deletedAt && deletedAt >= syncCardStamp(card)) {
        cards.delete(id);
      } else if (deletedAt) {
        delete deleted[id];
      }
    });
    return { cards: [...cards.values()], deleted };
  }

  function syncSignature(syncState) {
    const cards = [...syncState.cards].sort((a, b) => a.id.localeCompare(b.id));
    const deleted = {};
    Object.keys(syncState.deleted || {}).sort().forEach((id) => {
      deleted[id] = syncState.deleted[id];
    });
    return JSON.stringify({ version: 1, cards, deleted });
  }

  function buildCloudPayload(syncState) {
    return JSON.stringify({
      app: 'kotoba',
      version: 1,
      updatedAt: new Date().toISOString(),
      cards: syncState.cards,
      deleted: syncState.deleted
    }, null, 2);
  }

  async function githubRequest(path, options = {}, token = state.sync.token) {
    let response;
    try {
      response = await fetch(`${GITHUB_API}${path}`, {
        ...options,
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.headers || {})
        }
      });
    } catch (error) {
      const networkError = new Error('Нет связи с GitHub. Проверьте интернет — изменения сохранены локально.');
      networkError.code = 'network';
      throw networkError;
    }
    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        detail = body && typeof body.message === 'string' ? body.message : '';
      } catch (error) {
        detail = '';
      }
      let message;
      if (response.status === 401) {
        message = 'GitHub не принял токен. Проверьте, что он не истёк и создан с правом gist.';
      } else if (response.status === 403) {
        message = /rate limit/i.test(detail)
          ? 'GitHub временно ограничил запросы. Попробуйте чуть позже.'
          : 'Токену не хватает прав. Нужен доступ к Gists (gist).';
      } else if (response.status === 404) {
        message = 'Гист не найден. Возможно, он был удалён.';
      } else {
        message = `GitHub ответил ошибкой ${response.status}.`;
      }
      const apiError = new Error(message);
      apiError.status = response.status;
      throw apiError;
    }
    if (response.status === 204) return null;
    return response.json();
  }

  async function findCloudGist(token) {
    for (let page = 1; page <= 5; page += 1) {
      const gists = await githubRequest(`/gists?per_page=100&page=${page}`, {}, token);
      if (!Array.isArray(gists) || gists.length === 0) break;
      const exact = gists.find((gist) => gist && gist.description === GIST_DESCRIPTION
        && gist.files && gist.files[GIST_FILENAME]);
      const fallback = gists.find((gist) => gist && gist.files && gist.files[GIST_FILENAME]);
      if (exact || fallback) return exact || fallback;
      if (gists.length < 100) break;
    }
    return null;
  }

  async function fetchCloudState(settings) {
    const gist = await githubRequest(`/gists/${settings.gistId}`, {}, settings.token);
    if (gist && gist.html_url) settings.gistUrl = gist.html_url;
    const file = gist && gist.files ? gist.files[GIST_FILENAME] : null;
    if (!file) return emptySyncState();

    let content = typeof file.content === 'string' ? file.content : '';
    if (file.truncated && file.raw_url) {
      let rawResponse;
      try {
        rawResponse = await fetch(file.raw_url, {
          headers: {
            Authorization: `Bearer ${settings.token}`,
            Accept: 'application/vnd.github.raw'
          }
        });
      } catch (error) {
        throw new Error('Нет связи с GitHub. Проверьте интернет — изменения сохранены локально.');
      }
      if (!rawResponse.ok) throw new Error('Не удалось скачать данные из гиста.');
      content = await rawResponse.text();
    }
    if (!content.trim()) return emptySyncState();
    try {
      return normalizeSyncState(JSON.parse(content));
    } catch (error) {
      throw new Error('Файл словарика в гисте повреждён. Синхронизация остановлена, чтобы не потерять данные.');
    }
  }

  async function performCloudSync(settings) {
    let remote = emptySyncState();
    if (settings.gistId) {
      try {
        remote = await fetchCloudState(settings);
      } catch (error) {
        if (error.status === 404) {
          settings.gistId = '';
          settings.gistUrl = '';
        } else {
          throw error;
        }
      }
    }

    const merged = mergeSyncStates(localSyncState(), remote);
    const remoteSignature = syncSignature(remote);
    const mergedSignature = syncSignature(merged);
    const needsCreate = !settings.gistId;
    let created = false;
    let pushed = false;

    if (needsCreate) {
      const payload = buildCloudPayload(merged);
      const gist = await githubRequest('/gists', {
        method: 'POST',
        body: JSON.stringify({
          description: GIST_DESCRIPTION,
          public: false,
          files: { [GIST_FILENAME]: { content: payload } }
        })
      }, settings.token);
      settings.gistId = gist.id;
      settings.gistUrl = gist.html_url || `https://gist.github.com/${gist.id}`;
      created = true;
      pushed = true;
    } else if (mergedSignature !== remoteSignature) {
      const payload = buildCloudPayload(merged);
      const gist = await githubRequest(`/gists/${settings.gistId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          description: GIST_DESCRIPTION,
          files: { [GIST_FILENAME]: { content: payload } }
        })
      }, settings.token);
      if (gist && gist.html_url) settings.gistUrl = gist.html_url;
      pushed = true;
    }

    // If the user changed something while the network request was in flight,
    // keep those changes and schedule one more sync to push them.
    const finalMerged = mergeSyncStates(localSyncState(), merged);
    const hasUnpushedChanges = syncSignature(finalMerged) !== mergedSignature;
    state.cards = finalMerged.cards;
    state.deleted = finalMerged.deleted;
    saveCards({ skipSync: true });
    settings.lastSyncAt = Date.now();
    state.sync = settings;
    saveSyncSettings();
    renderAll();
    if (hasUnpushedChanges) scheduleCloudSync(250);
    return { created, pushed: pushed || hasUnpushedChanges, cards: finalMerged.cards.length };
  }

  function formatSyncTime(timestamp) {
    const difference = Date.now() - timestamp;
    if (difference < 60 * 1000) return 'только что';
    if (difference < 60 * 60 * 1000) return `${Math.max(1, Math.floor(difference / 60000))} мин назад`;
    const date = new Date(timestamp);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) {
      return `сегодня, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
    }
    return new Intl.DateTimeFormat('ru-RU', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    }).format(date);
  }

  function syncStatusText() {
    if (cloudStatus.state === 'syncing') return 'Синхронизирую с GitHub…';
    if (cloudStatus.state === 'error') {
      return `${cloudStatus.message} Данные сохранены локально и отправятся при следующей синхронизации.`;
    }
    if (cloudStatus.state === 'ok') {
      return state.sync.lastSyncAt
        ? `Словарик сохранён в приватном гисте (${formatSyncTime(state.sync.lastSyncAt)}).`
        : 'Словарик синхронизирован.';
    }
    return 'Облако подключено. Изменения сохраняются автоматически.';
  }

  function renderSyncDialogState() {
    if (!dom.syncDialog) return;
    const connected = Boolean(state.sync.token);
    dom.syncConnectView.hidden = connected;
    dom.syncConnectedView.hidden = !connected;

    if (!connected) {
      dom.syncConnectBtn.disabled = syncConnecting;
      dom.syncConnectBtn.textContent = syncConnecting ? 'Подключаюсь…' : 'Подключить';
      return;
    }

    dom.syncAccount.textContent = state.sync.login
      ? `Аккаунт GitHub: ${state.sync.login}. Словарик хранится в приватном гисте.`
      : 'Словарик хранится в приватном гисте GitHub.';
    if (state.sync.gistUrl) {
      dom.syncGistLink.href = state.sync.gistUrl;
      dom.syncGistLink.hidden = false;
    } else {
      dom.syncGistLink.hidden = true;
    }
    dom.syncLastTime.textContent = state.sync.lastSyncAt
      ? `Последнее сохранение: ${formatSyncTime(state.sync.lastSyncAt)}`
      : 'Ещё не синхронизировано';
    dom.syncNowBtn.disabled = cloudStatus.state === 'syncing';
    dom.syncNowBtn.textContent = cloudStatus.state === 'syncing' ? 'Синхронизация…' : 'Синхронизировать сейчас';
    dom.syncDisconnectBtn.disabled = cloudStatus.state === 'syncing';
    const status = cloudStatus.state === 'off' ? 'idle' : cloudStatus.state;
    dom.syncStatus.dataset.state = status;
    dom.syncStatus.textContent = syncStatusText();
  }

  function updateSyncUi() {
    const connected = Boolean(state.sync.token);
    const dotState = !connected ? 'off' : (cloudStatus.state === 'off' ? 'idle' : cloudStatus.state);
    document.querySelectorAll('.sync-dot').forEach((dot) => {
      dot.dataset.state = dotState;
    });
    document.querySelectorAll('.js-sync').forEach((button) => {
      let label = 'Облако: не подключено';
      if (connected) {
        if (cloudStatus.state === 'syncing') label = 'Облако: идёт синхронизация';
        else if (cloudStatus.state === 'error') label = 'Облако: ошибка синхронизации';
        else label = 'Облако: подключено и сохранено в GitHub Gist';
      }
      button.setAttribute('aria-label', label);
      button.title = connected ? 'GitHub Gist — синхронизация' : 'Хранить словарик в GitHub Gist';
    });
    renderSyncDialogState();
  }

  function setCloudStatus(status, message = '') {
    cloudStatus = { state: status, message: message || '' };
    updateSyncUi();
  }

  function scheduleCloudSync(delay = 1200) {
    if (!state.sync.token) return;
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = window.setTimeout(() => {
      syncDebounceTimer = null;
      if (dom.reviewDialog.open) {
        syncDeferred = true;
        return;
      }
      runCloudSync({ manual: false });
    }, delay);
  }

  async function runCloudSync(options = {}) {
    const { manual = false } = options;
    if (!state.sync.token) {
      if (manual) showToast('Сначала подключите облако GitHub', 'error');
      return false;
    }
    if (syncInFlight) {
      syncQueued = true;
      return false;
    }
    if (!manual && dom.reviewDialog.open) {
      syncDeferred = true;
      return false;
    }

    syncInFlight = true;
    setCloudStatus('syncing');
    try {
      const result = await performCloudSync(state.sync);
      setCloudStatus('ok');
      if (manual) {
        if (result.created) showToast('Приватный гист создан — словарик сохранён');
        else if (result.pushed) showToast('Словарик сохранён в GitHub Gist');
        else showToast('Словарик уже синхронизирован');
      }
      return true;
    } catch (error) {
      console.warn('Котоба: ошибка синхронизации.', error);
      setCloudStatus('error', error && error.message ? error.message : 'Не удалось связаться с GitHub.');
      if (manual) showToast(error && error.message ? error.message : 'Не удалось синхронизироваться с GitHub', 'error');
      return false;
    } finally {
      syncInFlight = false;
      updateSyncUi();
      if (syncQueued) {
        syncQueued = false;
        scheduleCloudSync(500);
      }
    }
  }

  function openSyncDialog() {
    syncConnecting = false;
    dom.syncToken.value = '';
    dom.syncTokenError.hidden = true;
    dom.syncTokenError.textContent = '';
    if (!dom.syncDialog.open) dom.syncDialog.showModal();
    syncBodyLock();
    updateSyncUi();
    window.requestAnimationFrame(() => {
      if (state.sync.token) dom.syncNowBtn.focus({ preventScroll: true });
      else dom.syncToken.focus({ preventScroll: true });
    });
  }

  async function handleSyncConnect(event) {
    event.preventDefault();
    if (syncConnecting) return;
    const token = dom.syncToken.value.trim();
    dom.syncTokenError.hidden = true;
    dom.syncTokenError.textContent = '';
    if (!token) {
      dom.syncTokenError.textContent = 'Вставьте личный токен GitHub.';
      dom.syncTokenError.hidden = false;
      dom.syncToken.focus();
      return;
    }

    syncConnecting = true;
    renderSyncDialogState();
    try {
      const user = await githubRequest('/user', {}, token);
      if (!user || !user.login) throw new Error('GitHub не вернул данные аккаунта.');
      const match = await findCloudGist(token);
      const settings = {
        token,
        gistId: match && match.id ? match.id : '',
        gistUrl: match && match.html_url ? match.html_url : '',
        login: user.login || '',
        lastSyncAt: 0
      };
      const result = await performCloudSync(settings);
      syncConnecting = false;
      dom.syncToken.value = '';
      cloudStatus = { state: 'ok', message: '' };
      updateSyncUi();
      showToast(result.created ? 'Приватный гист создан — словарик сохранён' : 'Облако подключено — словарик синхронизирован');
    } catch (error) {
      console.warn('Котоба: не удалось подключить облако.', error);
      syncConnecting = false;
      cloudStatus = { state: 'off', message: '' };
      updateSyncUi();
      dom.syncTokenError.textContent = error && error.message ? error.message : 'Не удалось подключиться к GitHub.';
      dom.syncTokenError.hidden = false;
      dom.syncToken.focus();
    }
  }

  function handleSyncDisconnect() {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
    syncDeferred = false;
    syncQueued = false;
    state.sync = emptySyncSettings();
    saveSyncSettings();
    cloudStatus = { state: 'off', message: '' };
    dom.syncToken.value = '';
    dom.syncTokenError.hidden = true;
    dom.syncTokenError.textContent = '';
    updateSyncUi();
    showToast('Облако отключено на этом устройстве. Гист и данные в нём остались.');
    window.requestAnimationFrame(() => dom.syncToken.focus({ preventScroll: true }));
  }

  // Global events

  function syncBodyLock() {
    const anyOpen = dom.dialogs.some((dialog) => dialog.open);
    const anyMaximized = dom.windowFrames.some((frame) => frame.classList.contains('is-maximized'));
    document.body.classList.toggle('has-open-dialog', anyOpen || anyMaximized);
  }

  function handleDialogClose(event) {
    syncBodyLock();
    if (event.target === dom.wordDialog) {
      state.editingId = null;
    } else if (event.target === dom.deleteDialog) {
      state.deletingId = null;
    } else if (event.target === dom.modeDialog) {
      state.pendingReview = null;
    } else if (event.target === dom.syncDialog) {
      dom.syncToken.value = '';
      dom.syncTokenError.hidden = true;
      dom.syncTokenError.textContent = '';
      syncConnecting = false;
      renderSyncDialogState();
    } else if (event.target === dom.reviewDialog) {
      state.review = null;
      dom.reviewStage.hidden = false;
      dom.reviewDone.hidden = true;
      dom.ratingPanel.hidden = true;
      dom.choicePanel.hidden = true;
      dom.typingPanel.hidden = true;
      dom.flashcardWrap.hidden = false;
      dom.reviewDialog.scrollTop = 0;
      renderAll();
      if (syncDeferred && state.sync.token) {
        syncDeferred = false;
        scheduleCloudSync(400);
      }
    }
  }

  function handleHeroPrimary() {
    const action = dom.heroPrimaryBtn.dataset.action;
    if (action === 'add') {
      openWordDialog();
      return;
    }
    if (action === 'review-due') {
      const now = Date.now();
      const dueCards = getDueCards(now);
      if (dueCards.length === 0) {
        renderAll(now);
        showToast('Сейчас нет слов для повторения');
        return;
      }
      openModeDialog(dueCards.map((card) => card.id), { mode: 'due', context: 'К повторению' });
      return;
    }
    if (action === 'review-all') {
      if (state.cards.length === 0) {
        openWordDialog();
        return;
      }
      openModeDialog(state.cards.map((card) => card.id), { mode: 'practice', context: 'Все слова' });
    }
  }

  function handleHeroSecondary() {
    const action = dom.heroSecondaryBtn.dataset.action;
    if (action === 'samples') {
      addExamples();
      return;
    }
    if (action === 'review-all' && state.cards.length > 0) {
      openModeDialog(state.cards.map((card) => card.id), { mode: 'practice', context: 'Все слова' });
    }
  }

  function handleDocumentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const addButton = target.closest('.js-add-word');
    if (addButton) {
      openWordDialog();
      return;
    }
    const navButton = target.closest('[data-nav]');
    if (navButton) {
      switchView(navButton.dataset.nav);
    }
  }

  function handleWordListClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const button = target.closest('[data-action]');
    if (!button) return;
    const id = button.dataset.id;
    const card = state.cards.find((item) => item.id === id);
    if (!card) {
      renderAll();
      return;
    }
    if (button.dataset.action === 'edit') openWordDialog(card);
    else if (button.dataset.action === 'delete') openDeleteDialog(id);
  }

  function handleEmptyAction(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const button = target.closest('[data-empty-action]');
    if (!button) return;
    const action = button.dataset.emptyAction;
    if (action === 'samples') {
      addExamples();
      return;
    }
    if (action === 'reset') {
      state.filter = 'all';
      state.search = '';
      dom.searchInput.value = '';
      renderDictionary();
      dom.searchInput.focus({ preventScroll: true });
    }
  }

  function handleGlobalKeydown(event) {
    if (event.key === 'Escape' && !dom.dialogs.some((dialog) => dialog.open)) {
      const maximized = dom.windowFrames.find((frame) => frame.classList.contains('is-maximized'));
      if (maximized) {
        event.preventDefault();
        setWindowMaximized(maximized, false);
        const maxButton = maximized.querySelector('.win-btn--max');
        if (maxButton) maxButton.focus({ preventScroll: true });
      }
      return;
    }
    if (!dom.reviewDialog.open || !state.review || dom.reviewStage.hidden) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const review = state.review;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    const focusedButton = target ? target.closest('button') : null;
    const continueKey = event.key === ' ' || event.code === 'Space' || event.key === 'Enter';

    if (review.quizMode === 'cards') {
      if (continueKey) {
        if (focusedButton) return;
        event.preventDefault();
        toggleReviewReveal();
        return;
      }
      if (review.revealed && RATING_KEYS[event.key]) {
        event.preventDefault();
        rateCurrent(RATING_KEYS[event.key]);
      }
      return;
    }

    if (review.quizMode === 'choice') {
      if (!review.choice) return;
      if (!review.choice.answered && ['1', '2', '3', '4'].includes(event.key)) {
        event.preventDefault();
        selectChoice(Number(event.key) - 1);
        return;
      }
      if (review.choice.answered && continueKey) {
        if (focusedButton) return;
        event.preventDefault();
        handleChoiceNext();
      }
      return;
    }

    if (review.typing && review.typing.answered && continueKey) {
      if (focusedButton) return;
      event.preventDefault();
      handleTypingNext();
    }
  }

  function handleStorageSync(event) {
    if (event.key === SYNC_STORAGE_KEY) {
      state.sync = loadSyncSettings();
      updateSyncUi();
      return;
    }
    if (event.key !== STORAGE_KEY) return;
    if (dom.dialogs.some((dialog) => dialog.open)) return;
    const store = loadCardStore();
    state.cards = store.cards;
    state.deleted = store.deleted;
    renderAll();
  }

  function refreshIfIdle() {
    if (document.hidden) return;
    if (dom.dialogs.some((dialog) => dialog.open)) return;
    renderAll(Date.now());
  }

  function bindEvents() {
    document.addEventListener('click', handleDocumentClick);
    dom.heroPrimaryBtn.addEventListener('click', handleHeroPrimary);
    dom.heroSecondaryBtn.addEventListener('click', handleHeroSecondary);
    dom.main.addEventListener('click', handleWindowAction);
    dom.windowTray.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target ? target.closest('[data-restore-window]') : null;
      if (button) restoreWindow(button.dataset.restoreWindow);
    });

    dom.dictionaryList.addEventListener('click', handleWordListClick);
    dom.dictionaryEmpty.addEventListener('click', handleEmptyAction);
    dom.filterButtons.forEach((button) => {
      button.addEventListener('click', () => {
        state.filter = button.dataset.filter;
        renderDictionary();
      });
    });
    dom.searchInput.addEventListener('input', () => {
      state.search = dom.searchInput.value;
      renderDictionary();
    });
    dom.clearSearchBtn.addEventListener('click', () => {
      state.search = '';
      dom.searchInput.value = '';
      renderDictionary();
      dom.searchInput.focus();
    });
    dom.sortSelect.addEventListener('change', () => {
      state.sort = dom.sortSelect.value;
      renderDictionary();
    });

    dom.wordForm.addEventListener('submit', handleWordSubmit);
    [dom.japanese, dom.reading, dom.translation, dom.example].forEach((input) => {
      input.addEventListener('input', clearWordErrors);
    });
    document.querySelectorAll('[data-close-dialog]').forEach((button) => {
      button.addEventListener('click', () => {
        const dialog = button.closest('dialog');
        if (dialog) dialog.close();
      });
    });
    [dom.wordDialog, dom.deleteDialog, dom.modeDialog, dom.syncDialog].forEach((dialog) => {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) dialog.close();
      });
    });
    dom.deleteConfirmBtn.addEventListener('click', handleDeleteConfirm);
    dom.modeOptions.forEach((button) => {
      button.addEventListener('click', () => handleModePick(button));
    });

    document.querySelectorAll('.js-export').forEach((button) => {
      button.addEventListener('click', exportCards);
    });
    document.querySelectorAll('.js-import').forEach((button) => {
      button.addEventListener('click', () => dom.importInput.click());
    });
    document.querySelectorAll('.js-sync').forEach((button) => {
      button.addEventListener('click', openSyncDialog);
    });
    dom.importInput.addEventListener('change', handleImportFile);
    dom.syncForm.addEventListener('submit', handleSyncConnect);
    dom.syncToken.addEventListener('input', () => {
      if (!dom.syncTokenError.hidden) {
        dom.syncTokenError.hidden = true;
        dom.syncTokenError.textContent = '';
      }
    });
    dom.syncNowBtn.addEventListener('click', () => runCloudSync({ manual: true }));
    dom.syncDisconnectBtn.addEventListener('click', handleSyncDisconnect);

    dom.flipCardBtn.addEventListener('click', toggleReviewReveal);
    dom.speakBtn.addEventListener('click', handleSpeak);
    dom.ratingButtons.forEach((button) => {
      button.addEventListener('click', () => rateCurrent(button.dataset.rating));
    });
    dom.choiceOptions.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target ? target.closest('.choice-option') : null;
      if (!button || button.disabled) return;
      selectChoice(Number(button.dataset.choiceIndex));
    });
    dom.choiceNextBtn.addEventListener('click', handleChoiceNext);
    dom.typingForm.addEventListener('submit', handleTypingSubmit);
    dom.typingInput.addEventListener('input', clearTypingError);
    dom.typingSkipBtn.addEventListener('click', handleTypingSkip);
    dom.typingNextBtn.addEventListener('click', handleTypingNext);
    dom.closeReviewBtn.addEventListener('click', () => dom.reviewDialog.close('exit'));
    dom.summaryDoneBtn.addEventListener('click', () => {
      dom.reviewDialog.close('home');
      switchView('today', { focusMain: false });
    });
    dom.summaryAgainBtn.addEventListener('click', handleSummaryAgain);
    dom.summaryModeBtn.addEventListener('click', handleSummaryMode);

    dom.dialogs.forEach((dialog) => {
      dialog.addEventListener('close', handleDialogClose);
      dialog.addEventListener('toggle', syncBodyLock);
    });

    document.addEventListener('keydown', handleGlobalKeydown);
    window.addEventListener('storage', handleStorageSync);
    window.setInterval(refreshIfIdle, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      refreshIfIdle();
      if (state.sync.token && Date.now() - (state.sync.lastSyncAt || 0) > 30000) {
        runCloudSync({ manual: false });
      }
    });
    window.addEventListener('online', () => {
      if (state.sync.token) runCloudSync({ manual: false });
    });
  }

  function cacheDom() {
    const ids = [
      'heroWindow', 'dueCount', 'dueUnit', 'dueDescription', 'heroPrimaryBtn', 'heroPrimaryIcon', 'heroPrimaryLabel',
      'heroSecondaryBtn', 'statTotal', 'statNew', 'statLearned', 'navDueBadge', 'navTotalCount', 'onboardingPanel',
      'duePanel', 'recentPanel', 'windowTray', 'todayColumns', 'duePreview', 'recentList', 'viewToday', 'viewDictionary',
      'main', 'dictSubtitle', 'searchInput',
      'clearSearchBtn', 'sortSelect', 'resultCount', 'dictionaryList', 'dictionaryEmpty', 'wordDialog',
      'wordDialogEyebrow', 'wordDialogTitle', 'wordSubmitBtn', 'wordForm', 'japanese', 'reading', 'translation',
      'example', 'japaneseError', 'translationError', 'wordFormError', 'deleteDialog', 'deleteWordName',
      'deleteConfirmBtn', 'deleteCancelBtn', 'reviewDialog', 'reviewEyebrow', 'reviewTitle', 'reviewProgress',
      'reviewProgressBar', 'reviewProgressLabel', 'closeReviewBtn', 'reviewStage', 'reviewDone', 'flashcardWrap',
      'flipCardBtn', 'cardFront', 'cardBack', 'cardJapanese', 'cardTranslation', 'cardReadingRow', 'cardReading',
      'cardExample', 'ratingPanel', 'ratingTitle', 'speakBtn', 'intervalAgain', 'intervalHard', 'intervalGood',
      'intervalEasy', 'summaryTitle', 'summaryText', 'summaryStats', 'summaryDoneBtn', 'summaryAgainBtn',
      'summaryModeBtn', 'modeDialog', 'modeDialogSubtitle', 'choicePanel', 'choicePrompt', 'choiceReading',
      'choiceOptions', 'choiceHint', 'choiceFeedback', 'choiceFeedbackStatus', 'choiceFeedbackAnswer', 'choiceNextBtn',
      'typingPanel', 'typingBar', 'typingBarLabel', 'typingKicker', 'typingPrompt', 'typingSubprompt', 'typingForm',
      'typingLabel', 'typingInput', 'typingSubmitBtn', 'typingError', 'typingSkipBtn', 'typingFeedback',
      'typingFeedbackStatus', 'typingFeedbackAnswer', 'typingNextBtn', 'syncDialog', 'syncConnectView',
      'syncConnectedView', 'syncForm', 'syncToken', 'syncTokenError', 'syncConnectBtn', 'syncAccount', 'syncLastTime',
      'syncGistLink', 'syncStatus', 'syncNowBtn', 'syncDisconnectBtn', 'importInput', 'toastRegion'
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
    dom.navItems = Array.from(document.querySelectorAll('.nav-item'));
    dom.views = Array.from(document.querySelectorAll('[data-view-panel]'));
    dom.filterButtons = Array.from(document.querySelectorAll('[data-filter]'));
    dom.filterCounts = Array.from(document.querySelectorAll('[data-filter-count]'));
    dom.modeOptions = Array.from(document.querySelectorAll('[data-review-mode]'));
    dom.ratingButtons = Array.from(document.querySelectorAll('[data-rating]'));
    dom.ratingIntervals = {
      again: dom.intervalAgain,
      hard: dom.intervalHard,
      good: dom.intervalGood,
      easy: dom.intervalEasy
    };
    dom.dialogs = [dom.wordDialog, dom.deleteDialog, dom.modeDialog, dom.syncDialog, dom.reviewDialog];
    dom.windowFrames = Array.from(document.querySelectorAll('[data-window]'));
  }

  function init() {
    cacheDom();
    buildWindowControls();
    const cardStore = loadCardStore();
    state.cards = cardStore.cards;
    state.deleted = cardStore.deleted;
    state.sync = loadSyncSettings();
    state.sort = dom.sortSelect.value;
    bindEvents();
    renderAll();
    updateSyncUi();
    syncBodyLock();
    if (state.sync.token) {
      window.setTimeout(() => runCloudSync({ manual: false }), 400);
    }
    if (storageLoadFailed) {
      showToast('Не удалось прочитать сохранённые данные. Можно импортировать копию словаря.', 'error');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
