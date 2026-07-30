// ==UserScript==
// @name         豆瓣 ↔ Bangumi 收藏同步助手
// @namespace    https://github.com/QiuHong-1202/FlomoCopyNoteTampermonkey
// @version      0.2.7
// @description  在豆瓣与 Bangumi 之间预览并慢速同步动画、影视、书籍、音乐和游戏收藏
// @author       QiuHong-1202
// @match        https://www.douban.com/*
// @match        https://movie.douban.com/*
// @match        https://book.douban.com/*
// @match        https://music.douban.com/*
// @match        https://bangumi.tv/*
// @match        https://bgm.tv/*
// @match        https://chii.in/*
// @grant        GM_deleteValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      accounts.douban.com
// @connect      www.douban.com
// @connect      movie.douban.com
// @connect      book.douban.com
// @connect      music.douban.com
// @connect      bangumi.tv
// @connect      bgm.tv
// @connect      chii.in
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const SCRIPT_TAG = '[豆瓣 ↔ Bangumi 同步助手]';
  const SCRIPT_VERSION = '0.2.7';
  const STORAGE_CONFIG = 'dbbs-config-v1';
  const STORAGE_MATCH_CACHE = 'dbbs-match-cache-v1';
  const STORAGE_COLLECTION_SNAPSHOTS = 'dbbs-collection-snapshots-v1';
  const STORAGE_EXECUTION_LOCK = 'dbbs-execution-lock-v1';
  const CACHE_VERSION = 1;
  const MATCH_CACHE_EXPORT_SCHEMA = 'douban-bangumi-match-cache';
  const MATCH_CACHE_EXPORT_VERSION = 1;
  const SNAPSHOT_EXPORT_SCHEMA = 'douban-bangumi-collection-snapshots';
  const SNAPSHOT_EXPORT_VERSION = 1;
  const SNAPSHOT_VERSION = 1;
  const COLLECTION_PARSER_VERSION = 1;
  const MAX_MATCH_CACHE_ENTRIES = 2000;
  const MAX_MATCH_CACHE_IMPORT_ENTRIES = 5000;
  const MAX_MATCH_CACHE_IMPORT_BYTES = 5 * 1024 * 1024;
  const MAX_SNAPSHOT_IMPORT_BYTES = 20 * 1024 * 1024;
  const MAX_COLLECTION_SNAPSHOTS = 12;
  const MAX_SNAPSHOT_ITEMS = 20000;
  const SNAPSHOT_TOUCH_INTERVAL_MS = 30 * 60 * 1000;
  const PLAN_PAGE_SIZE = 50;
  const EXECUTION_LOCK_TTL_MS = 10 * 60 * 1000;
  const COMMON_STATUSES = ['wish', 'do', 'collect'];
  const STATUS_META = {
    wish: { label: '想看 / 想读 / 想听 / 想玩', short: '想', bangumiId: '1' },
    collect: { label: '看过 / 读过 / 听过 / 玩过', short: '完成', bangumiId: '2' },
    do: { label: '在看 / 在读 / 在听 / 在玩', short: '进行中', bangumiId: '3' },
    on_hold: { label: '搁置', short: '搁置', bangumiId: '4' },
    dropped: { label: '抛弃', short: '抛弃', bangumiId: '5' },
  };
  const MEDIA_META = {
    anime: {
      label: '动画',
      doubanType: 'movie',
      doubanHost: 'movie.douban.com',
      doubanSearchCat: '1002',
      bangumiType: 'anime',
      bangumiCat: '2',
    },
    real: {
      label: '三次元影视',
      doubanType: 'movie',
      doubanHost: 'movie.douban.com',
      doubanSearchCat: '1002',
      bangumiType: 'real',
      bangumiCat: '6',
    },
    book: {
      label: '书籍',
      doubanType: 'book',
      doubanHost: 'book.douban.com',
      doubanSearchCat: '1001',
      bangumiType: 'book',
      bangumiCat: '1',
    },
    music: {
      label: '音乐',
      doubanType: 'music',
      doubanHost: 'music.douban.com',
      doubanSearchCat: '1003',
      bangumiType: 'music',
      bangumiCat: '3',
    },
    game: {
      label: '游戏',
      doubanType: 'game',
      doubanHost: 'www.douban.com',
      doubanSearchCat: '3114',
      bangumiType: 'game',
      bangumiCat: '4',
    },
  };
  const DEFAULT_CONFIG = {
    doubanProfile: '',
    bangumiProfile: '',
    direction: 'douban-bangumi',
    media: 'anime',
    statuses: ['wish', 'do', 'collect'],
    previewMode: 'quick',
    writeDelaySeconds: 3,
    overwriteMetadata: false,
    readGapMs: 1200,
  };

  function sleep(milliseconds) {
    return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
  }

  async function controlledSleep(milliseconds, controller) {
    const endAt = Date.now() + Math.max(0, milliseconds);
    while (Date.now() < endAt) {
      await controller?.checkpoint();
      await sleep(Math.min(250, endAt - Date.now()));
    }
    await controller?.checkpoint();
  }

  function clamp(number, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, number));
  }

  function paginateRows(rows, requestedPage = 1, pageSize = PLAN_PAGE_SIZE) {
    const safeRows = Array.isArray(rows) ? rows : [];
    const safePageSize = Math.max(1, Math.trunc(Number(pageSize) || PLAN_PAGE_SIZE));
    const totalPages = Math.max(1, Math.ceil(safeRows.length / safePageSize));
    const page = clamp(Math.trunc(Number(requestedPage) || 1), 1, totalPages);
    const start = (page - 1) * safePageSize;
    return {
      rows: safeRows.slice(start, start + safePageSize),
      page,
      pageSize: safePageSize,
      totalItems: safeRows.length,
      totalPages,
    };
  }

  function randomBetween(minimum, maximum) {
    return Math.floor(Math.random() * (maximum - minimum + 1)) + minimum;
  }

  function compactText(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function limitedText(value, maximumLength = 500) {
    return compactText(value).slice(0, maximumLength);
  }

  function hashText(value) {
    const text = String(value || '');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function normalizeTitle(value) {
    return String(value || '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/(?:第\s*)?([0-9一二三四五六七八九十]+)\s*(?:季|期)$/u, ' $1')
      .replace(/[‐‑‒–—―〜～·・:：,，.。!！?？'"“”‘’「」『』【】()[\]{}<>《》〈〉/\\|_+=*&^%$#@~`]/g, ' ')
      .replace(/\s+/g, '')
      .trim();
  }

  function normalizedTitleBigrams(normalized) {
    if (!normalized) return [];
    if (normalized.length === 1) return [normalized];
    const result = [];
    for (let index = 0; index < normalized.length - 1; index += 1) {
      result.push(normalized.slice(index, index + 2));
    }
    return result;
  }

  function titleBigrams(value) {
    return normalizedTitleBigrams(normalizeTitle(value));
  }

  function createTitleScoreProfile(value) {
    const normalized = normalizeTitle(value);
    if (!normalized) return null;
    const bigrams = normalizedTitleBigrams(normalized);
    const bigramCounts = new Map();
    bigrams.forEach((pair) => {
      bigramCounts.set(pair, (bigramCounts.get(pair) || 0) + 1);
    });
    return {
      normalized,
      bigrams,
      bigramCounts,
    };
  }

  function diceSimilarityFromProfiles(left, right) {
    if (!left || !right) return 0;
    if (left.normalized === right.normalized) return 1;
    const [smaller, larger] = left.bigramCounts.size <= right.bigramCounts.size
      ? [left.bigramCounts, right.bigramCounts]
      : [right.bigramCounts, left.bigramCounts];
    let overlap = 0;
    smaller.forEach((count, pair) => {
      overlap += Math.min(count, larger.get(pair) || 0);
    });
    return (2 * overlap) / (left.bigrams.length + right.bigrams.length);
  }

  function diceSimilarity(left, right) {
    return diceSimilarityFromProfiles(
      createTitleScoreProfile(left),
      createTitleScoreProfile(right),
    );
  }

  function uniqueStrings(values) {
    const result = [];
    const seen = new Set();
    values.forEach((value) => {
      const text = compactText(value);
      const key = normalizeTitle(text);
      if (text && key && !seen.has(key)) {
        seen.add(key);
        result.push(text);
      }
    });
    return result;
  }

  function extractYear(value) {
    const match = String(value || '').match(/(?:^|\D)((?:19|20)\d{2})(?:\D|$)/);
    return match ? match[1] : '';
  }

  function getAliases(item) {
    return uniqueStrings([
      ...(Array.isArray(item?.aliases) ? item.aliases : []),
      item?.title,
      item?.originalTitle,
    ]);
  }

  function createItemScoreProfile(item) {
    return {
      aliases: getAliases(item)
        .map((alias) => createTitleScoreProfile(alias))
        .filter(Boolean),
      year: item?.year || extractYear(item?.releaseDate || item?.rawInfo),
    };
  }

  function scoreItemProfiles(left, right) {
    let best = 0;

    for (const leftName of left.aliases) {
      for (const rightName of right.aliases) {
        const normalizedLeft = leftName.normalized;
        const normalizedRight = rightName.normalized;
        if (!normalizedLeft || !normalizedRight) continue;
        if (normalizedLeft === normalizedRight) {
          if (left.year && right.year && left.year !== right.year) {
            best = Math.max(best, 0.82);
            continue;
          }
          if (normalizedLeft.length >= 3 || (left.year && left.year === right.year)) return 1;
          best = Math.max(best, 0.86);
          continue;
        }

        let score = diceSimilarityFromProfiles(leftName, rightName);
        if (
          normalizedLeft.length >= 4
          && normalizedRight.length >= 4
          && (normalizedLeft.includes(normalizedRight) || normalizedRight.includes(normalizedLeft))
        ) {
          const lengthRatio = Math.min(normalizedLeft.length, normalizedRight.length)
            / Math.max(normalizedLeft.length, normalizedRight.length);
          score = Math.max(score, 0.78 + lengthRatio * 0.17);
        }
        best = Math.max(best, score);
      }
    }

    if (left.year && right.year) {
      best += left.year === right.year ? 0.025 : -0.12;
    }
    return clamp(best, 0, 1);
  }

  function scoreItems(left, right) {
    return scoreItemProfiles(
      createItemScoreProfile(left),
      createItemScoreProfile(right),
    );
  }

  function createBigramItemIndex(profiles) {
    const index = new Map();
    profiles.forEach((profile, itemIndex) => {
      const tokens = new Set();
      profile.aliases.forEach((alias) => {
        alias.bigrams.forEach((pair) => tokens.add(pair));
      });
      tokens.forEach((pair) => {
        if (!index.has(pair)) index.set(pair, []);
        index.get(pair).push(itemIndex);
      });
    });
    return index;
  }

  function indexedCandidateItems(profile, index) {
    const candidates = new Set();
    profile.aliases.forEach((alias) => {
      alias.bigrams.forEach((pair) => {
        index.get(pair)?.forEach((itemIndex) => candidates.add(itemIndex));
      });
    });
    return Array.from(candidates).sort((a, b) => a - b);
  }

  function pairCollections(leftItems, rightItems, threshold = 0.88) {
    const candidates = [];
    const leftRanks = leftItems.map(() => ({ best: -1, second: -1 }));
    const rightRanks = rightItems.map(() => ({ best: -1, second: -1 }));
    const leftProfiles = leftItems.map((item) => createItemScoreProfile(item));
    const rightProfiles = rightItems.map((item) => createItemScoreProfile(item));
    // Without a shared bigram the score can only receive the 0.025 same-year bonus.
    // A normal candidate also needs a 0.06 ambiguity gap, so indexed matching is
    // equivalent to a full scan at thresholds of 0.085 or higher.
    const bigramIndex = threshold >= 0.085 ? createBigramItemIndex(rightProfiles) : null;
    const updateRank = (rank, score) => {
      if (score > rank.best) {
        rank.second = rank.best;
        rank.best = score;
      } else if (score > rank.second) {
        rank.second = score;
      }
    };
    leftProfiles.forEach((left, leftIndex) => {
      const rightIndexes = bigramIndex
        ? indexedCandidateItems(left, bigramIndex)
        : rightProfiles.keys();
      for (const rightIndex of rightIndexes) {
        const score = scoreItemProfiles(left, rightProfiles[rightIndex]);
        updateRank(leftRanks[leftIndex], score);
        updateRank(rightRanks[rightIndex], score);
        if (score >= threshold) candidates.push({ leftIndex, rightIndex, score });
      }
    });
    const safeCandidates = candidates.filter((candidate) => {
      const requiredGap = candidate.score >= 0.98 ? 0.04 : 0.06;
      const leftRank = leftRanks[candidate.leftIndex];
      const rightRank = rightRanks[candidate.rightIndex];
      const isBestForBoth = candidate.score === leftRank.best && candidate.score === rightRank.best;
      const leftGap = leftRank.second < 0 ? 1 : candidate.score - leftRank.second;
      const rightGap = rightRank.second < 0 ? 1 : candidate.score - rightRank.second;
      return isBestForBoth && leftGap >= requiredGap && rightGap >= requiredGap;
    });
    safeCandidates.sort((a, b) => b.score - a.score);

    const leftUsed = new Set();
    const rightUsed = new Set();
    const pairs = [];
    safeCandidates.forEach((candidate) => {
      if (leftUsed.has(candidate.leftIndex) || rightUsed.has(candidate.rightIndex)) return;
      leftUsed.add(candidate.leftIndex);
      rightUsed.add(candidate.rightIndex);
      pairs.push({
        left: leftItems[candidate.leftIndex],
        right: rightItems[candidate.rightIndex],
        score: candidate.score,
      });
    });
    return {
      pairs,
      leftUnmatched: leftItems.filter((_, index) => !leftUsed.has(index)),
      rightUnmatched: rightItems.filter((_, index) => !rightUsed.has(index)),
    };
  }

  function chooseSearchCandidate(source, candidates) {
    const ranked = candidates
      .map((candidate) => ({ candidate, score: scoreItems(source, candidate) }))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    const runnerUp = ranked[1];
    if (!best) return null;
    const gap = best.score - (runnerUp?.score || 0);
    const requiredGap = best.score >= 0.98 ? 0.04 : 0.06;
    return {
      ...best,
      gap,
      autoAccept: best.score >= 0.9 && (!runnerUp || gap >= requiredGap),
    };
  }

  function convertRating(rating, fromSite, toSite) {
    const value = Number(rating) || 0;
    if (!value) return 0;
    if (fromSite === 'douban' && toSite === 'bangumi') return clamp(Math.round(value * 2), 1, 10);
    if (fromSite === 'bangumi' && toSite === 'douban') return clamp(Math.ceil(value / 2), 1, 5);
    return value;
  }

  function parseDoubanUserId(value) {
    const text = compactText(value);
    const match = text.match(/douban\.com\/people\/([^/?#]+)/i);
    if (match) return decodeURIComponent(match[1]);
    return /^[\w.-]+$/.test(text) ? text : '';
  }

  function parseBangumiProfile(value) {
    const text = compactText(value);
    const match = text.match(/(?:bangumi\.tv|bgm\.tv|chii\.in)\/user\/([^/?#]+)/i);
    if (match) {
      const hostMatch = text.match(/(?:https?:\/\/)?(bangumi\.tv|bgm\.tv|chii\.in)/i);
      return {
        userId: decodeURIComponent(match[1]),
        host: hostMatch ? hostMatch[1].toLowerCase() : 'bangumi.tv',
      };
    }
    return /^[\w.-]+$/.test(text)
      ? { userId: text, host: 'bangumi.tv' }
      : { userId: '', host: 'bangumi.tv' };
  }

  function absoluteUrl(url, base) {
    try {
      return new URL(url, base).href;
    } catch (_error) {
      return '';
    }
  }

  function requestUrlForLog(value) {
    try {
      const url = new URL(value);
      return `${url.origin}${url.pathname}`;
    } catch (_error) {
      return '[无法解析的 URL]';
    }
  }

  function makeRowId(prefix = 'row') {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi?.randomUUID) return `${prefix}-${cryptoApi.randomUUID()}`;
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function formToSearchParams(form) {
    const params = new URLSearchParams();
    Array.from(form?.elements || []).forEach((element) => {
      if (!element.name || element.disabled) return;
      const type = String(element.type || '').toLowerCase();
      if (['submit', 'button', 'file', 'reset'].includes(type)) return;
      if (['checkbox', 'radio'].includes(type) && !element.checked) return;
      params.append(element.name, element.value || '');
    });
    return params;
  }

  function setParam(params, key, value) {
    params.delete(key);
    if (value !== undefined && value !== null) params.set(key, String(value));
  }

  function parseHtml(html) {
    return new DOMParser().parseFromString(String(html || ''), 'text/html');
  }

  function readablePageText(doc) {
    const body = doc.body?.cloneNode(true);
    body?.querySelectorAll('script, style, noscript, template').forEach((node) => node.remove());
    return compactText(body?.textContent);
  }

  function getStorageValue(key, fallback) {
    if (typeof GM_getValue === 'function') return GM_getValue(key, fallback);
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : JSON.parse(value);
    } catch (_error) {
      return fallback;
    }
  }

  function setStorageValue(key, value) {
    if (typeof GM_setValue === 'function') return GM_setValue(key, value);
    localStorage.setItem(key, JSON.stringify(value));
    return undefined;
  }

  function deleteStorageValue(key) {
    if (typeof GM_deleteValue === 'function') return GM_deleteValue(key);
    localStorage.removeItem(key);
    return undefined;
  }

  function storedObjectEntryCount(key) {
    const stored = getStorageValue(key, {});
    return stored && typeof stored === 'object' && !Array.isArray(stored)
      ? Object.keys(stored).length
      : 0;
  }

  function acquireExecutionLock() {
    const now = Date.now();
    const existing = getStorageValue(STORAGE_EXECUTION_LOCK, null);
    if (
      existing?.token
      && now - Number(existing.heartbeatAt || existing.startedAt || 0) < EXECUTION_LOCK_TTL_MS
    ) {
      return { token: '', existing };
    }
    const token = makeRowId('execution');
    const lock = { token, startedAt: now, heartbeatAt: now };
    setStorageValue(STORAGE_EXECUTION_LOCK, lock);
    const confirmed = getStorageValue(STORAGE_EXECUTION_LOCK, null);
    return confirmed?.token === token
      ? { token, existing: null }
      : { token: '', existing: confirmed };
  }

  function refreshExecutionLock(token) {
    const current = getStorageValue(STORAGE_EXECUTION_LOCK, null);
    if (!token || current?.token !== token) {
      throw new Error('另一个页面取得了执行锁，本队列已安全停止');
    }
    setStorageValue(STORAGE_EXECUTION_LOCK, {
      ...current,
      heartbeatAt: Date.now(),
    });
  }

  function releaseExecutionLock(token) {
    const current = getStorageValue(STORAGE_EXECUTION_LOCK, null);
    if (token && current?.token === token) deleteStorageValue(STORAGE_EXECUTION_LOCK);
  }

  class TaskController {
    constructor() {
      this.cancelled = false;
      this.paused = false;
      this.pauseWaiters = [];
    }

    cancel() {
      this.cancelled = true;
      this.resume();
    }

    pause() {
      this.paused = true;
    }

    resume() {
      this.paused = false;
      this.pauseWaiters.splice(0).forEach((resolve) => resolve());
    }

    async checkpoint() {
      if (this.cancelled) throw new Error('任务已取消');
      if (this.paused) {
        await new Promise((resolve) => this.pauseWaiters.push(resolve));
      }
      if (this.cancelled) throw new Error('任务已取消');
    }
  }

  class PoliteHttpClient {
    constructor({ gapMs = 900, onRequest = () => {} } = {}) {
      this.gapMs = gapMs;
      this.onRequest = onRequest;
      this.lastRequestAt = 0;
    }

    async waitForSlot(controller) {
      await controller?.checkpoint();
      const elapsed = Date.now() - this.lastRequestAt;
      const wait = Math.max(0, this.gapMs - elapsed);
      if (wait) await controlledSleep(wait, controller);
      await controller?.checkpoint();
    }

    async request(url, options = {}, controller) {
      await this.waitForSlot(controller);
      this.lastRequestAt = Date.now();
      this.onRequest({ url, method: options.method || 'GET' });

      let attempt = 0;
      while (attempt < 3) {
        attempt += 1;
        try {
          const response = await this.rawRequest(url, options);
          if ([429, 502, 503, 504].includes(response.status) && attempt < 3) {
            await controlledSleep(2500 * attempt + randomBetween(200, 900), controller);
            continue;
          }
          if (response.status < 200 || response.status >= 400) {
            const error = new Error(`请求失败（HTTP ${response.status}）`);
            error.retryable = false;
            throw error;
          }
          if (/accounts\.douban\.com\/passport\/login|\/login(?:[/?#]|$)/i.test(response.finalUrl || '')) {
            const error = new Error('登录状态不可用，请先在对应站点登录');
            error.retryable = false;
            throw error;
          }
          return response;
        } catch (error) {
          if (attempt >= 3 || controller?.cancelled || error.retryable === false) throw error;
          await controlledSleep(1800 * attempt + randomBetween(100, 700), controller);
        }
      }
      throw new Error('请求失败');
    }

    rawRequest(url, options) {
      if (typeof GM_xmlhttpRequest !== 'function') {
        return Promise.reject(new Error('当前环境不支持跨站请求，请在 Tampermonkey 中运行'));
      }
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: options.method || 'GET',
          url,
          data: options.data,
          headers: options.headers || {},
          timeout: options.timeout || 20000,
          responseType: 'text',
          anonymous: false,
          withCredentials: true,
          onload: (response) => resolve({
            status: response.status,
            text: response.responseText || '',
            finalUrl: response.finalUrl || url,
            headers: response.responseHeaders || '',
          }),
          ontimeout: () => reject(new Error('请求超时')),
          onerror: () => reject(new Error('网络请求失败')),
          onabort: () => reject(new Error('请求已中止')),
        });
      });
    }
  }

  function doubanCollectionUrl(userId, mediaKey, status, start = 0) {
    const media = MEDIA_META[mediaKey];
    if (media.doubanType === 'game') {
      const query = new URLSearchParams({ action: status });
      if (start) query.set('start', String(start));
      return `https://www.douban.com/people/${encodeURIComponent(userId)}/games?${query}`;
    }
    const query = start
      ? `?start=${start}&sort=time&rating=all&filter=all&mode=grid`
      : '';
    return `https://${media.doubanHost}/people/${encodeURIComponent(userId)}/${status}${query}`;
  }

  function bangumiCollectionUrl(userId, mediaKey, status, page = 1, host = 'bangumi.tv') {
    const media = MEDIA_META[mediaKey];
    const query = page > 1 ? `?page=${page}` : '';
    return `https://${host}/${media.bangumiType}/list/${encodeURIComponent(userId)}/${status}${query}`;
  }

  function isAnimationDoubanItem(rawInfo) {
    const text = compactText(rawInfo);
    return /(?:^|\/|\s)动画(?:\/|\s|$)/u.test(text)
      || /\banimation\b/i.test(text)
      || /アニメ/u.test(text);
  }

  function parseDoubanStandardItems(doc, mediaKey, status) {
    return Array.from(doc.querySelectorAll('#content .grid-view > .item')).map((element) => {
      const titleLink = element.querySelector('.info .title a');
      const href = titleLink?.getAttribute('href') || '';
      const id = href.match(/\/subject\/(\d+)/)?.[1] || '';
      const titleText = compactText(titleLink?.textContent);
      const aliases = uniqueStrings(titleText.split('/'));
      const rawInfo = compactText(element.querySelector('.info .intro')?.textContent);
      const ratingClass = element.querySelector('[class^="rating"][class$="-t"]')?.className || '';
      const rating = Number(ratingClass.match(/rating(\d)-t/)?.[1] || 0);
      const tags = compactText(element.querySelector('.info .tags')?.textContent)
        .replace(/^标签:\s*/u, '');
      return {
        site: 'douban',
        id,
        media: mediaKey,
        status,
        title: aliases[0] || titleText,
        originalTitle: aliases[1] || '',
        aliases,
        url: href,
        cover: element.querySelector('.pic img')?.getAttribute('src') || '',
        rawInfo,
        releaseDate: rawInfo.match(/\d{4}-\d{2}-\d{2}/)?.[0] || '',
        year: extractYear(rawInfo),
        rating,
        tags,
        comment: compactText(element.querySelector('.info .comment')?.textContent),
        collectedAt: compactText(element.querySelector('.info .date')?.textContent),
      };
    }).filter((item) => {
      if (!item.id) return false;
      if (mediaKey === 'anime') return isAnimationDoubanItem(item.rawInfo);
      if (mediaKey === 'real') return !isAnimationDoubanItem(item.rawInfo);
      return true;
    });
  }

  function parseDoubanGameItems(doc, status) {
    return Array.from(doc.querySelectorAll('.game-list .common-item')).map((element) => {
      const titleLink = element.querySelector('.content .title a[href*="/game/"]');
      const href = titleLink?.getAttribute('href') || '';
      const id = href.match(/\/game\/(\d+)/)?.[1] || '';
      const title = compactText(titleLink?.textContent);
      const description = element.querySelector('.content .desc')?.cloneNode(true);
      description?.querySelectorAll('.rating-info').forEach((node) => node.remove());
      const rawInfo = compactText(description?.textContent);
      const ratingClass = element.querySelector('.rating-info .rating-star')?.className || '';
      const rating = Number(ratingClass.match(/allstar(\d)0/)?.[1] || 0);
      const tags = compactText(element.querySelector('.rating-info .tags')?.textContent)
        .replace(/^标签:\s*/u, '');
      const content = element.querySelector('.content');
      const commentElement = Array.from(content?.children || []).find((child) => (
        child.tagName === 'DIV'
        && !child.classList.contains('title')
        && !child.classList.contains('desc')
        && !child.classList.contains('user-operation')
      ));
      return {
        site: 'douban',
        id,
        media: 'game',
        status,
        title,
        originalTitle: '',
        aliases: [title],
        url: href,
        cover: element.querySelector('.pic img')?.getAttribute('src') || '',
        rawInfo,
        releaseDate: Array.from(rawInfo.matchAll(/\d{4}-\d{2}-\d{2}/g)).at(-1)?.[0] || '',
        year: extractYear(rawInfo),
        rating,
        tags,
        comment: compactText(commentElement?.textContent),
        collectedAt: compactText(element.querySelector('.rating-info .date')?.textContent),
      };
    }).filter((item) => item.id);
  }

  function parseDoubanBookItems(doc, status) {
    return Array.from(doc.querySelectorAll('#content .subject-item')).map((element) => {
      const titleLink = element.querySelector('.info h2 a[href*="/subject/"]');
      const href = titleLink?.getAttribute('href') || '';
      const id = href.match(/\/subject\/(\d+)/)?.[1] || '';
      const fullTitle = compactText(titleLink?.textContent);
      const title = compactText(titleLink?.getAttribute('title')) || fullTitle.split(/\s+:\s+/u)[0];
      const rawInfo = compactText(element.querySelector('.info .pub')?.textContent);
      const ratingClass = element.querySelector('[class^="rating"][class$="-t"]')?.className || '';
      const rating = Number(ratingClass.match(/rating(\d)-t/)?.[1] || 0);
      const tags = compactText(element.querySelector('.short-note .tags, .info .tags')?.textContent)
        .replace(/^标签:\s*/u, '');
      const dateText = compactText(element.querySelector('.short-note .date, .info .date')?.textContent);
      return {
        site: 'douban',
        id,
        media: 'book',
        status,
        title,
        originalTitle: '',
        aliases: uniqueStrings([title, fullTitle, ...fullTitle.split(/\s+:\s+/u)]),
        url: href,
        cover: element.querySelector('.pic img')?.getAttribute('src') || '',
        rawInfo,
        releaseDate: rawInfo.match(/\d{4}-\d{1,2}(?:-\d{1,2})?/)?.[0] || '',
        year: extractYear(rawInfo),
        rating,
        tags,
        comment: compactText(element.querySelector('.short-note .comment, .info .comment')?.textContent),
        collectedAt: dateText.match(/\d{4}-\d{1,2}-\d{1,2}/)?.[0] || '',
      };
    }).filter((item) => item.id);
  }

  function getDoubanPageCount(doc, mediaKey) {
    if (mediaKey === 'game') {
      const starts = Array.from(doc.querySelectorAll('a[href*="start="]'))
        .map((link) => Number(link.getAttribute('href')?.match(/[?&]start=(\d+)/)?.[1] || 0));
      return starts.length ? Math.floor(Math.max(...starts) / 15) + 1 : 1;
    }
    const countText = compactText(doc.querySelector('.mode .subject-num, .subject-num')?.textContent);
    const total = Number(countText.match(/\/\s*(\d+)/)?.[1] || 0);
    return total ? Math.ceil(total / 15) : 1;
  }

  function parseBangumiItems(doc, mediaKey, status, host = 'bangumi.tv') {
    return Array.from(doc.querySelectorAll('#browserItemList > li')).map((element) => {
      const titleLink = element.querySelector('h3 a.l, h3 a[href*="/subject/"]');
      const href = titleLink?.getAttribute('href') || '';
      const id = href.match(/\/subject\/(\d+)/)?.[1] || '';
      const title = compactText(titleLink?.textContent);
      const originalTitle = compactText(element.querySelector('h3 .grey')?.textContent);
      const rawInfo = compactText(element.querySelector('.info')?.textContent);
      const collectInfo = element.querySelector('.collectInfo');
      const collectText = compactText(collectInfo?.textContent);
      const ratingClass = collectInfo?.querySelector('.starlight')?.className || '';
      const rating = Number(ratingClass.match(/stars(\d+)/)?.[1] || 0);
      const tags = collectText.match(/标签:\s*(.*?)(?:\s*\/|$)/u)?.[1]?.trim() || '';
      const collectedAt = collectText.match(/\d{4}-\d{1,2}-\d{1,2}/)?.[0] || '';
      return {
        site: 'bangumi',
        id,
        media: mediaKey,
        status,
        title,
        originalTitle,
        aliases: uniqueStrings([title, originalTitle]),
        url: absoluteUrl(href, `https://${host}`),
        cover: element.querySelector('.subjectCover img')?.getAttribute('src') || '',
        rawInfo,
        releaseDate: rawInfo.match(/\d{4}[年/-]\d{1,2}[月/-]\d{1,2}/)?.[0] || '',
        year: extractYear(rawInfo),
        rating,
        tags,
        comment: compactText(element.querySelector('#comment_box, .text_main_even, .comment')?.textContent),
        collectedAt,
      };
    }).filter((item) => item.id);
  }

  function getBangumiPageCount(doc) {
    const pages = Array.from(doc.querySelectorAll('#multipage a[href*="page="]'))
      .map((link) => Number(link.getAttribute('href')?.match(/[?&]page=(\d+)/)?.[1] || 0));
    return pages.length ? Math.max(...pages) : 1;
  }

  function assertUsefulCollectionPage(doc, site, expectedSelector) {
    const bodyText = readablePageText(doc);
    const hasCollectionItems = Boolean(doc.querySelector(
      '#browserItemList > li, #content .grid-view > .item, #content .subject-item, .game-list .common-item',
    ));
    if (/验证码|captcha|异常请求|访问过于频繁/u.test(bodyText)) {
      throw new Error(`${site} 要求人机验证或暂时限制访问，请稍后重试`);
    }
    if (/页面不存在|条目不存在|找不到你请求的页面|404 Not Found/i.test(bodyText)) {
      throw new Error(`${site} 收藏页面不存在，请检查主页 ID`);
    }
    if (
      !hasCollectionItems
      && /根据.{0,20}隐私设置|仅自己可见|没有权限|无权访问|禁止访问|permission denied/i.test(bodyText)
    ) {
      throw new Error(`${site} 收藏列表不可访问，请检查该账号的隐私设置`);
    }
    if (/登录豆瓣|登录 Bangumi|sign in/i.test(bodyText) && !/收藏|看过|想看/u.test(bodyText)) {
      throw new Error(`${site} 登录状态不可用`);
    }
    if (expectedSelector && !doc.querySelector(expectedSelector)) {
      throw new Error(`${site} 收藏页结构无法识别，站点页面可能已经更新`);
    }
  }

  async function fetchDoubanCollections({
    userId,
    mediaKey,
    statuses,
    client,
    controller,
    onProgress,
    onPage = () => {},
  }) {
    const result = [];
    for (let statusIndex = 0; statusIndex < statuses.length; statusIndex += 1) {
      const status = statuses[statusIndex];
      let page = 1;
      let totalPages = 1;
      do {
        await controller.checkpoint();
        const start = (page - 1) * 15;
        const url = doubanCollectionUrl(userId, mediaKey, status, start);
        onProgress(`扫描豆瓣 · ${STATUS_META[status].short} · 第 ${page}${totalPages > 1 ? `/${totalPages}` : ''} 页`);
        const response = await client.request(url, {}, controller);
        const doc = parseHtml(response.text);
        const expectedSelector = mediaKey === 'game'
          ? '.game-list'
          : mediaKey === 'book'
            ? '#content .subject-list, #content .subject-item'
            : '#content .grid-view';
        assertUsefulCollectionPage(doc, '豆瓣', expectedSelector);
        totalPages = Math.max(totalPages, getDoubanPageCount(doc, mediaKey));
        const items = mediaKey === 'game'
          ? parseDoubanGameItems(doc, status)
          : mediaKey === 'book'
            ? parseDoubanBookItems(doc, status)
            : parseDoubanStandardItems(doc, mediaKey, status);
        result.push(...items);
        onPage({
          site: 'douban',
          status,
          page,
          totalPages,
          items,
        });
        page += 1;
      } while (page <= totalPages);
    }
    return result;
  }

  async function fetchBangumiCollections({
    userId,
    host,
    mediaKey,
    statuses,
    client,
    controller,
    onProgress,
    onPage = () => {},
  }) {
    const result = [];
    for (const status of statuses) {
      let page = 1;
      let totalPages = 1;
      do {
        await controller.checkpoint();
        const url = bangumiCollectionUrl(userId, mediaKey, status, page, host);
        onProgress(`扫描 Bangumi · ${STATUS_META[status].short} · 第 ${page}${totalPages > 1 ? `/${totalPages}` : ''} 页`);
        const response = await client.request(url, {}, controller);
        const doc = parseHtml(response.text);
        assertUsefulCollectionPage(doc, 'Bangumi', '#browserItemList');
        totalPages = Math.max(totalPages, getBangumiPageCount(doc));
        const items = parseBangumiItems(doc, mediaKey, status, host);
        result.push(...items);
        onPage({
          site: 'bangumi',
          status,
          page,
          totalPages,
          items,
        });
        page += 1;
      } while (page <= totalPages);
    }
    return result;
  }

  function normalizeSnapshotStatuses(statuses, site) {
    const allowed = site === 'douban'
      ? COMMON_STATUSES
      : Object.keys(STATUS_META);
    return Array.from(new Set(
      (Array.isArray(statuses) ? statuses : []).filter((status) => allowed.includes(status)),
    )).sort();
  }

  function makeCollectionScope({ site, userId, host = '', media, statuses }) {
    if (!['douban', 'bangumi'].includes(site)) return null;
    const normalizedUserId = compactText(userId);
    const normalizedStatuses = normalizeSnapshotStatuses(statuses, site);
    if (!normalizedUserId || !MEDIA_META[media] || !normalizedStatuses.length) return null;
    return {
      site,
      userId: normalizedUserId,
      host: site === 'bangumi' && /^(?:bangumi\.tv|bgm\.tv|chii\.in)$/i.test(host)
        ? host.toLowerCase()
        : '',
      media,
      statuses: normalizedStatuses,
    };
  }

  function snapshotScopeKey(scope) {
    const normalized = makeCollectionScope(scope || {});
    if (!normalized) return '';
    return `${normalized.site}:${hashText(JSON.stringify(normalized))}`;
  }

  function sanitizeCollectionItem(item, scope) {
    const id = String(item?.id || '');
    const title = limitedText(item?.title, 300);
    if (
      !scope
      || item?.site !== scope.site
      || item?.media !== scope.media
      || !/^\d+$/.test(id)
      || !scope.statuses.includes(item?.status)
      || !title
    ) {
      return null;
    }
    const originalTitle = limitedText(item.originalTitle, 300);
    const aliases = uniqueStrings([
      ...(Array.isArray(item.aliases) ? item.aliases : []),
      title,
      originalTitle,
    ]).slice(0, 20).map((alias) => alias.slice(0, 300));
    const maximumRating = scope.site === 'douban' ? 5 : 10;
    return {
      site: scope.site,
      id,
      media: scope.media,
      status: item.status,
      title,
      originalTitle,
      aliases,
      url: canonicalSubjectUrl(scope.site, id, scope.media, scope.host),
      rawInfo: limitedText(item.rawInfo, 1500),
      releaseDate: limitedText(item.releaseDate, 50),
      year: /^\d{4}$/.test(String(item.year || '')) ? String(item.year) : '',
      rating: clamp(Number(item.rating) || 0, 0, maximumRating),
      tags: limitedText(item.tags, 1200),
      comment: limitedText(item.comment, 5000),
      collectedAt: limitedText(item.collectedAt, 50),
    };
  }

  function collectionPageSignature(items, totalPages = 1) {
    const compactItems = (Array.isArray(items) ? items : []).map((item) => [
      String(item?.site || ''),
      String(item?.id || ''),
      String(item?.media || ''),
      String(item?.status || ''),
      compactText(item?.title),
      compactText(item?.originalTitle),
      String(item?.year || ''),
      Number(item?.rating) || 0,
      compactText(item?.tags),
      compactText(item?.comment),
      compactText(item?.collectedAt),
    ]);
    return hashText(JSON.stringify({
      totalPages: Math.max(1, Number(totalPages) || 1),
      items: compactItems,
    }));
  }

  function createVerificationRecorder() {
    const verification = {};
    return {
      verification,
      onPage({ status, page, totalPages, items }) {
        if (page !== 1) return;
        verification[status] = {
          pageCount: Math.max(1, Number(totalPages) || 1),
          firstPageItemCount: Array.isArray(items) ? items.length : 0,
          firstPageSignature: collectionPageSignature(items, totalPages),
        };
      },
    };
  }

  function normalizeSnapshotVerification(verification, scope) {
    if (!verification || typeof verification !== 'object') return null;
    const normalized = {};
    for (const status of scope.statuses) {
      const entry = verification[status];
      const pageCount = Number(entry?.pageCount);
      const firstPageItemCount = Number(entry?.firstPageItemCount);
      const firstPageSignature = String(entry?.firstPageSignature || '');
      if (
        !Number.isInteger(pageCount)
        || pageCount < 1
        || !Number.isInteger(firstPageItemCount)
        || firstPageItemCount < 0
        || !/^[0-9a-f]{8}$/.test(firstPageSignature)
      ) {
        return null;
      }
      normalized[status] = { pageCount, firstPageItemCount, firstPageSignature };
    }
    return normalized;
  }

  function createCollectionSnapshot(scopeInput, items, verification, savedAt = Date.now()) {
    const scope = makeCollectionScope(scopeInput || {});
    if (!scope) throw new Error('收藏快照范围无效');
    if (!Array.isArray(items) || items.length > MAX_SNAPSHOT_ITEMS) {
      throw new Error(`收藏快照条目数无效（最多 ${MAX_SNAPSHOT_ITEMS} 条）`);
    }
    const sanitizedItems = items.map((item) => sanitizeCollectionItem(item, scope));
    if (sanitizedItems.some((item) => !item)) throw new Error('收藏快照包含无效条目');
    const normalizedVerification = normalizeSnapshotVerification(verification, scope);
    if (!normalizedVerification) throw new Error('收藏快照缺少快速校验信息');
    const numericSavedAt = Number(savedAt);
    if (!Number.isFinite(numericSavedAt) || numericSavedAt <= 0) {
      throw new Error('收藏快照时间无效');
    }
    return {
      version: SNAPSHOT_VERSION,
      parserVersion: COLLECTION_PARSER_VERSION,
      scope,
      savedAt: numericSavedAt,
      lastUsedAt: numericSavedAt,
      itemCount: sanitizedItems.length,
      contentHash: hashText(JSON.stringify(sanitizedItems)),
      verification: normalizedVerification,
      items: sanitizedItems,
    };
  }

  function normalizeCollectionSnapshot(snapshot, expectedKey = '') {
    if (
      !snapshot
      || typeof snapshot !== 'object'
      || Number(snapshot.version) !== SNAPSHOT_VERSION
      || Number(snapshot.parserVersion) !== COLLECTION_PARSER_VERSION
    ) {
      return null;
    }
    try {
      const normalized = createCollectionSnapshot(
        snapshot.scope,
        snapshot.items,
        snapshot.verification,
        snapshot.savedAt,
      );
      if (expectedKey && snapshotScopeKey(normalized.scope) !== expectedKey) return null;
      if (String(snapshot.contentHash || '') !== normalized.contentHash) return null;
      normalized.lastUsedAt = Number.isFinite(Number(snapshot.lastUsedAt))
        ? Number(snapshot.lastUsedAt)
        : normalized.savedAt;
      return normalized;
    } catch (_error) {
      return null;
    }
  }

  function readCollectionSnapshotStore() {
    const stored = getStorageValue(STORAGE_COLLECTION_SNAPSHOTS, {});
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  }

  function listCollectionSnapshots(store = readCollectionSnapshotStore()) {
    return Object.entries(store)
      .map(([key, rawSnapshot]) => {
        const snapshot = normalizeCollectionSnapshot(rawSnapshot, key);
        return snapshot ? { ...snapshot, storageKey: key } : null;
      })
      .filter(Boolean);
  }

  function writeCollectionSnapshotStore(store) {
    const entries = Object.entries(store && typeof store === 'object' ? store : {})
      .map(([key, snapshot]) => [key, normalizeCollectionSnapshot(snapshot, key)])
      .filter(([, snapshot]) => Boolean(snapshot))
      .sort((a, b) => (
        Number(b[1].lastUsedAt || b[1].savedAt) - Number(a[1].lastUsedAt || a[1].savedAt)
      ))
      .slice(0, MAX_COLLECTION_SNAPSHOTS);
    const persisted = Object.fromEntries(entries);
    setStorageValue(STORAGE_COLLECTION_SNAPSHOTS, persisted);
    return persisted;
  }

  function createCollectionSnapshotExport(store, exportedAt = new Date().toISOString()) {
    const snapshots = Object.entries(store && typeof store === 'object' ? store : {})
      .map(([key, snapshot]) => normalizeCollectionSnapshot(snapshot, key))
      .filter(Boolean)
      .sort((a, b) => Number(b.savedAt) - Number(a.savedAt))
      .map((snapshot) => ({
        scope: snapshot.scope,
        savedAt: snapshot.savedAt,
        verification: snapshot.verification,
        items: snapshot.items,
      }));
    return {
      schema: SNAPSHOT_EXPORT_SCHEMA,
      version: SNAPSHOT_EXPORT_VERSION,
      parserVersion: COLLECTION_PARSER_VERSION,
      exportedAt,
      scriptVersion: SCRIPT_VERSION,
      snapshots,
    };
  }

  function parseCollectionSnapshotExport(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('快照文件不是有效的 JSON 对象');
    }
    if (payload.schema !== SNAPSHOT_EXPORT_SCHEMA) {
      throw new Error('这不是豆瓣 ↔ Bangumi 收藏快照文件');
    }
    if (Number(payload.version) !== SNAPSHOT_EXPORT_VERSION) {
      throw new Error(`不支持的收藏快照版本：${payload.version ?? '未知'}`);
    }
    if (Number(payload.parserVersion) !== COLLECTION_PARSER_VERSION) {
      throw new Error('收藏快照来自不兼容的页面解析版本，请重新扫描');
    }
    if (!Array.isArray(payload.snapshots)) throw new Error('收藏快照缺少 snapshots 数组');
    if (payload.snapshots.length > MAX_COLLECTION_SNAPSHOTS) {
      throw new Error(`收藏快照数量过多（最多 ${MAX_COLLECTION_SNAPSHOTS} 份）`);
    }

    const store = {};
    let invalid = 0;
    let duplicates = 0;
    payload.snapshots.forEach((entry) => {
      try {
        const snapshot = createCollectionSnapshot(
          entry?.scope,
          entry?.items,
          entry?.verification,
          entry?.savedAt,
        );
        const key = snapshotScopeKey(snapshot.scope);
        if (store[key]) {
          duplicates += 1;
          if (Number(store[key].savedAt) >= Number(snapshot.savedAt)) return;
        }
        store[key] = snapshot;
      } catch (_error) {
        invalid += 1;
      }
    });
    return {
      store,
      valid: Object.keys(store).length,
      invalid,
      duplicates,
    };
  }

  function mergeCollectionSnapshotStores(currentStore, incomingStore) {
    const merged = {};
    Object.entries(currentStore && typeof currentStore === 'object' ? currentStore : {})
      .forEach(([key, snapshot]) => {
        const normalized = normalizeCollectionSnapshot(snapshot, key);
        if (normalized) merged[key] = normalized;
      });
    const stats = {
      added: 0,
      updated: 0,
      skipped: 0,
    };
    Object.entries(incomingStore && typeof incomingStore === 'object' ? incomingStore : {})
      .forEach(([key, snapshot]) => {
        const normalized = normalizeCollectionSnapshot(snapshot, key);
        if (!normalized) return;
        const current = merged[key];
        if (!current) {
          merged[key] = normalized;
          stats.added += 1;
        } else if (Number(normalized.savedAt) > Number(current.savedAt)) {
          merged[key] = normalized;
          stats.updated += 1;
        } else {
          stats.skipped += 1;
        }
      });
    return { store: merged, stats };
  }

  function saveCollectionSnapshot(scope, items, verification) {
    const snapshot = createCollectionSnapshot(scope, items, verification);
    const key = snapshotScopeKey(snapshot.scope);
    const store = readCollectionSnapshotStore();
    store[key] = snapshot;
    writeCollectionSnapshotStore(store);
    return { ...snapshot, storageKey: key };
  }

  function snapshotCoversScope(snapshot, requestedScopeInput) {
    const requestedScope = makeCollectionScope(requestedScopeInput || {});
    if (!snapshot || !requestedScope) return false;
    const scope = snapshot.scope;
    return Boolean(
      scope?.site === requestedScope.site
      && scope.userId === requestedScope.userId
      && scope.host === requestedScope.host
      && scope.media === requestedScope.media
      && requestedScope.statuses.every((status) => scope.statuses.includes(status))
    );
  }

  function findCollectionSnapshot(requestedScope, snapshots = listCollectionSnapshots()) {
    return snapshots
      .filter((snapshot) => snapshot && snapshotCoversScope(snapshot, requestedScope))
      .sort((a, b) => Number(b.savedAt) - Number(a.savedAt))[0] || null;
  }

  function touchCollectionSnapshots(snapshots) {
    const now = Date.now();
    const targets = (Array.isArray(snapshots) ? snapshots : [snapshots])
      .filter((snapshot) => (
        snapshot?.storageKey
        && now - Number(snapshot.lastUsedAt || snapshot.savedAt) >= SNAPSHOT_TOUCH_INTERVAL_MS
      ));
    if (!targets.length) return;
    const store = readCollectionSnapshotStore();
    let changed = false;
    targets.forEach((snapshot) => {
      const current = normalizeCollectionSnapshot(store[snapshot.storageKey], snapshot.storageKey);
      if (!current) return;
      current.lastUsedAt = now;
      store[snapshot.storageKey] = current;
      snapshot.lastUsedAt = now;
      changed = true;
    });
    if (!changed) return;
    writeCollectionSnapshotStore(store);
  }

  function collectionItemsFromSnapshot(snapshot, requestedScope) {
    if (!snapshotCoversScope(snapshot, requestedScope)) return [];
    const statuses = new Set(requestedScope.statuses);
    return snapshot.items.filter((item) => statuses.has(item.status));
  }

  function snapshotReference(snapshot) {
    return snapshot?.storageKey
      ? {
        storageKey: snapshot.storageKey,
        savedAt: Number(snapshot.savedAt),
        contentHash: String(snapshot.contentHash || ''),
      }
      : null;
  }

  function snapshotReferencesStillCurrent(references) {
    if (!Array.isArray(references) || !references.length) return false;
    const store = readCollectionSnapshotStore();
    return references.every((reference) => {
      const current = normalizeCollectionSnapshot(store[reference.storageKey], reference.storageKey);
      return Boolean(
        current
        && Number(current.savedAt) === Number(reference.savedAt)
        && current.contentHash === reference.contentHash
      );
    });
  }

  function invalidateCollectionSnapshots({ site = '', userId = '', media = '' } = {}) {
    const store = readCollectionSnapshotStore();
    let removed = 0;
    Object.entries(store).forEach(([key, rawSnapshot]) => {
      const snapshot = normalizeCollectionSnapshot(rawSnapshot, key);
      if (!snapshot) {
        delete store[key];
        removed += 1;
        return;
      }
      if (
        (!site || snapshot.scope.site === site)
        && (!userId || snapshot.scope.userId === userId)
        && (!media || snapshot.scope.media === media)
      ) {
        delete store[key];
        removed += 1;
      }
    });
    writeCollectionSnapshotStore(store);
    return removed;
  }

  function makePreviewCollectionScopes(config, profiles) {
    const doubanStatuses = config.direction === 'douban-bangumi'
      ? config.statuses
      : COMMON_STATUSES;
    const bangumiStatuses = config.direction === 'bangumi-douban'
      ? config.statuses
      : [...COMMON_STATUSES, 'on_hold', 'dropped'];
    return {
      douban: makeCollectionScope({
        site: 'douban',
        userId: profiles.doubanUserId,
        media: config.media,
        statuses: doubanStatuses,
      }),
      bangumi: makeCollectionScope({
        site: 'bangumi',
        userId: profiles.bangumiUserId,
        host: profiles.bangumiHost,
        media: config.media,
        statuses: bangumiStatuses,
      }),
    };
  }

  async function fetchCollectionScope(scope, context) {
    const recorder = createVerificationRecorder();
    const common = {
      mediaKey: scope.media,
      statuses: scope.statuses,
      client: context.client,
      controller: context.controller,
      onProgress: context.onProgress,
      onPage: recorder.onPage,
    };
    const items = scope.site === 'douban'
      ? await fetchDoubanCollections({ ...common, userId: scope.userId })
      : await fetchBangumiCollections({
        ...common,
        userId: scope.userId,
        host: scope.host,
      });
    return saveCollectionSnapshot(scope, items, recorder.verification);
  }

  async function verifyCollectionSnapshot(snapshot, requestedScope, context) {
    if (!snapshotCoversScope(snapshot, requestedScope)) {
      return { unchanged: false, reason: '快照范围不匹配' };
    }
    for (const status of requestedScope.statuses) {
      await context.controller.checkpoint();
      const siteLabel = requestedScope.site === 'douban' ? '豆瓣' : 'Bangumi';
      context.onProgress(`快速校验 ${siteLabel} · ${STATUS_META[status].short}`);
      const url = requestedScope.site === 'douban'
        ? doubanCollectionUrl(requestedScope.userId, requestedScope.media, status, 0)
        : bangumiCollectionUrl(
          requestedScope.userId,
          requestedScope.media,
          status,
          1,
          requestedScope.host,
        );
      const response = await context.client.request(url, {}, context.controller);
      const doc = parseHtml(response.text);
      let totalPages;
      let items;
      if (requestedScope.site === 'douban') {
        const expectedSelector = requestedScope.media === 'game'
          ? '.game-list'
          : requestedScope.media === 'book'
            ? '#content .subject-list, #content .subject-item'
            : '#content .grid-view';
        assertUsefulCollectionPage(doc, '豆瓣', expectedSelector);
        totalPages = getDoubanPageCount(doc, requestedScope.media);
        items = requestedScope.media === 'game'
          ? parseDoubanGameItems(doc, status)
          : requestedScope.media === 'book'
            ? parseDoubanBookItems(doc, status)
            : parseDoubanStandardItems(doc, requestedScope.media, status);
      } else {
        assertUsefulCollectionPage(doc, 'Bangumi', '#browserItemList');
        totalPages = getBangumiPageCount(doc);
        items = parseBangumiItems(doc, requestedScope.media, status, requestedScope.host);
      }
      const expected = snapshot.verification[status];
      const signature = collectionPageSignature(items, totalPages);
      if (
        !expected
        || Number(expected.pageCount) !== Number(totalPages)
        || Number(expected.firstPageItemCount) !== items.length
        || expected.firstPageSignature !== signature
      ) {
        return {
          unchanged: false,
          reason: `${STATUS_META[status].short}列表发生变化`,
          status,
        };
      }
    }
    return { unchanged: true, reason: '首屏与分页抽样一致' };
  }

  function searchQueriesForItem(item) {
    return getAliases(item)
      .map((value) => compactText(value).slice(0, 70))
      .filter(Boolean)
      .slice(0, 2);
  }

  function parseBangumiSearchResults(doc, mediaKey, host) {
    return Array.from(doc.querySelectorAll('#browserItemList > li')).slice(0, 12).map((element) => {
      const titleLink = element.querySelector('h3 a.l, h3 a[href*="/subject/"]');
      const href = titleLink?.getAttribute('href') || '';
      const id = href.match(/\/subject\/(\d+)/)?.[1] || '';
      const title = compactText(titleLink?.textContent);
      const originalTitle = compactText(element.querySelector('h3 .grey')?.textContent);
      const rawInfo = compactText(element.querySelector('.info')?.textContent);
      return {
        site: 'bangumi',
        id,
        media: mediaKey,
        title,
        originalTitle,
        aliases: uniqueStrings([title, originalTitle]),
        url: absoluteUrl(href, `https://${host}`),
        rawInfo,
        year: extractYear(rawInfo),
      };
    }).filter((item) => item.id);
  }

  function unwrapDoubanSearchUrl(href) {
    if (!href) return '';
    try {
      const url = new URL(href, 'https://www.douban.com');
      for (const key of ['url', 'target', 'redirect_url']) {
        const value = url.searchParams.get(key);
        if (value) return decodeURIComponent(value);
      }
      return url.href;
    } catch (_error) {
      return href;
    }
  }

  function parseDoubanSearchResults(doc, mediaKey) {
    const media = MEDIA_META[mediaKey];
    return Array.from(doc.querySelectorAll('.search-result .result-list .result, #content .result-list .result'))
      .slice(0, 15)
      .map((element) => {
        const titleLink = element.querySelector('.content .title a, .title h3 > a, h3 a');
        const href = unwrapDoubanSearchUrl(titleLink?.getAttribute('href') || '');
        const idPattern = media.doubanType === 'game' ? /\/game\/(\d+)/ : /\/subject\/(\d+)/;
        const id = href.match(idPattern)?.[1] || '';
        const title = compactText(titleLink?.textContent);
        const castText = compactText(element.querySelector('.subject-cast, .subject-info, .content')?.textContent);
        const originalTitle = castText.match(/原名:\s*([^/]+)/u)?.[1]?.trim() || '';
        return {
          site: 'douban',
          id,
          media: mediaKey,
          title,
          originalTitle,
          aliases: uniqueStrings([title, originalTitle]),
          url: href,
          rawInfo: castText,
          year: extractYear(castText),
        };
      })
      .filter((item) => item.id);
  }

  async function searchBangumi(item, mediaKey, host, client, controller, onProgress) {
    const candidatesById = new Map();
    for (const query of searchQueriesForItem(item)) {
      await controller.checkpoint();
      onProgress(`在 Bangumi 匹配《${item.title}》`);
      const url = `https://${host}/subject_search/${encodeURIComponent(query)}?cat=${MEDIA_META[mediaKey].bangumiCat}`;
      const response = await client.request(url, {}, controller);
      parseBangumiSearchResults(parseHtml(response.text), mediaKey, host)
        .forEach((candidate) => candidatesById.set(candidate.id, candidate));
      const current = chooseSearchCandidate(item, Array.from(candidatesById.values()));
      if (current?.autoAccept) break;
    }
    return chooseSearchCandidate(item, Array.from(candidatesById.values()));
  }

  async function searchDouban(item, mediaKey, client, controller, onProgress) {
    const candidatesById = new Map();
    for (const query of searchQueriesForItem(item)) {
      await controller.checkpoint();
      onProgress(`在豆瓣匹配《${item.title}》`);
      const cat = MEDIA_META[mediaKey].doubanSearchCat;
      const params = new URLSearchParams({ q: query });
      if (cat) params.set('cat', cat);
      const url = `https://www.douban.com/search?${params}`;
      const response = await client.request(url, {}, controller);
      parseDoubanSearchResults(parseHtml(response.text), mediaKey)
        .forEach((candidate) => candidatesById.set(candidate.id, candidate));
      const current = chooseSearchCandidate(item, Array.from(candidatesById.values()));
      if (current?.autoAccept) break;
    }
    return chooseSearchCandidate(item, Array.from(candidatesById.values()));
  }

  function cacheKey(item, targetSite, mediaKey) {
    return `${CACHE_VERSION}:${item.site}:${item.id}:${targetSite}:${mediaKey}`;
  }

  function parseMatchCacheKey(value) {
    const match = String(value || '').match(
      /^(\d+):(douban|bangumi):(\d+):(douban|bangumi):(anime|real|book|music|game)$/,
    );
    if (!match || Number(match[1]) !== CACHE_VERSION || match[2] === match[4]) return null;
    return {
      version: Number(match[1]),
      sourceSite: match[2],
      sourceId: match[3],
      targetSite: match[4],
      media: match[5],
    };
  }

  function canonicalSubjectUrl(site, id, mediaKey, bangumiHost = 'bangumi.tv') {
    if (site === 'bangumi') {
      const host = /^(?:bangumi\.tv|bgm\.tv|chii\.in)$/i.test(bangumiHost)
        ? bangumiHost.toLowerCase()
        : 'bangumi.tv';
      return `https://${host}/subject/${encodeURIComponent(id)}`;
    }
    const media = MEDIA_META[mediaKey];
    return media?.doubanType === 'game'
      ? `https://www.douban.com/game/${encodeURIComponent(id)}/`
      : `https://${media?.doubanHost || 'www.douban.com'}/subject/${encodeURIComponent(id)}/`;
  }

  function sanitizeMatchSource(source, parsedKey) {
    const sourceSite = parsedKey.sourceSite;
    const sourceId = parsedKey.sourceId;
    return {
      site: sourceSite,
      id: sourceId,
      media: parsedKey.media,
      title: limitedText(source?.title, 240),
      originalTitle: limitedText(source?.originalTitle, 240),
      year: /^\d{4}$/.test(String(source?.year || '')) ? String(source.year) : '',
    };
  }

  function sanitizeMatchCandidate(candidate, parsedKey) {
    const id = String(candidate?.id || '');
    if (!/^\d+$/.test(id)) return null;
    const title = limitedText(candidate?.title, 240) || `#${id}`;
    const aliases = uniqueStrings([
      ...(Array.isArray(candidate?.aliases) ? candidate.aliases : []),
      title,
      candidate?.originalTitle,
    ]).slice(0, 16).map((alias) => alias.slice(0, 240));
    return {
      site: parsedKey.targetSite,
      id,
      media: parsedKey.media,
      title,
      originalTitle: limitedText(candidate?.originalTitle, 240),
      aliases,
      url: canonicalSubjectUrl(parsedKey.targetSite, id, parsedKey.media),
      releaseDate: limitedText(candidate?.releaseDate, 40),
      year: /^\d{4}$/.test(String(candidate?.year || '')) ? String(candidate.year) : '',
    };
  }

  function normalizeMatchCacheEntry(key, entry) {
    const parsedKey = parseMatchCacheKey(key);
    if (!parsedKey || !entry || typeof entry !== 'object') return null;
    const savedAt = Number(entry.savedAt);
    if (!Number.isFinite(savedAt) || savedAt <= 0) return null;
    if (entry.targetSite && entry.targetSite !== parsedKey.targetSite) return null;

    let match = null;
    if (entry.match !== null && entry.match !== undefined) {
      if (!entry.match || typeof entry.match !== 'object') return null;
      const candidate = sanitizeMatchCandidate(entry.match.candidate, parsedKey);
      if (!candidate) return null;
      match = {
        candidate,
        score: clamp(Number(entry.match.score) || 0, 0, 1),
        gap: clamp(Number(entry.match.gap) || 0, 0, 1),
        autoAccept: Boolean(entry.match.autoAccept),
      };
    }

    return {
      source: sanitizeMatchSource(entry.source, parsedKey),
      targetSite: parsedKey.targetSite,
      match,
      savedAt,
    };
  }

  function normalizeMatchCache(cache) {
    const normalized = {};
    Object.entries(cache && typeof cache === 'object' ? cache : {}).forEach(([key, entry]) => {
      const safeEntry = normalizeMatchCacheEntry(key, entry);
      if (safeEntry) normalized[key] = safeEntry;
    });
    return normalized;
  }

  function readMatchCache() {
    const stored = getStorageValue(STORAGE_MATCH_CACHE, {});
    return normalizeMatchCache(stored);
  }

  function writeMatchCache(cache) {
    const normalized = normalizeMatchCache(cache);
    const entries = Object.entries(normalized)
      .sort((a, b) => Number(b[1].savedAt) - Number(a[1].savedAt))
      .slice(0, MAX_MATCH_CACHE_ENTRIES);
    const persisted = Object.fromEntries(entries);
    setStorageValue(STORAGE_MATCH_CACHE, persisted);
    return persisted;
  }

  function createMatchCacheExport(cache, exportedAt = new Date().toISOString()) {
    const normalized = normalizeMatchCache(cache);
    return {
      schema: MATCH_CACHE_EXPORT_SCHEMA,
      version: MATCH_CACHE_EXPORT_VERSION,
      exportedAt,
      scriptVersion: SCRIPT_VERSION,
      entries: Object.entries(normalized)
        .sort((a, b) => Number(b[1].savedAt) - Number(a[1].savedAt))
        .map(([key, entry]) => ({ key, ...entry })),
    };
  }

  function parseMatchCacheExport(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('缓存文件不是有效的 JSON 对象');
    }
    if (payload.schema !== MATCH_CACHE_EXPORT_SCHEMA) {
      throw new Error('这不是豆瓣 ↔ Bangumi 匹配缓存文件');
    }
    if (Number(payload.version) !== MATCH_CACHE_EXPORT_VERSION) {
      throw new Error(`不支持的匹配缓存版本：${payload.version ?? '未知'}`);
    }
    if (!Array.isArray(payload.entries)) throw new Error('匹配缓存缺少 entries 数组');
    if (payload.entries.length > MAX_MATCH_CACHE_IMPORT_ENTRIES) {
      throw new Error(`匹配缓存条目过多（最多 ${MAX_MATCH_CACHE_IMPORT_ENTRIES} 条）`);
    }

    const cache = {};
    let invalid = 0;
    let duplicates = 0;
    payload.entries.forEach((entry) => {
      const key = entry && typeof entry === 'object' ? String(entry.key || '') : '';
      const normalized = normalizeMatchCacheEntry(key, entry);
      if (!normalized) {
        invalid += 1;
        return;
      }
      if (cache[key]) {
        duplicates += 1;
        if (Number(cache[key].savedAt) >= Number(normalized.savedAt)) return;
      }
      cache[key] = normalized;
    });
    return {
      cache,
      valid: Object.keys(cache).length,
      invalid,
      duplicates,
    };
  }

  function mergeMatchCaches(currentCache, incomingCache) {
    const merged = normalizeMatchCache(currentCache);
    const incoming = normalizeMatchCache(incomingCache);
    const stats = {
      added: 0,
      updated: 0,
      skipped: 0,
    };
    Object.entries(incoming).forEach(([key, entry]) => {
      const current = merged[key];
      if (!current) {
        merged[key] = entry;
        stats.added += 1;
      } else if (Number(entry.savedAt) > Number(current.savedAt)) {
        merged[key] = entry;
        stats.updated += 1;
      } else {
        stats.skipped += 1;
      }
    });
    return { cache: merged, stats };
  }

  function usableCachedMatch(entry) {
    if (!entry) return false;
    if (entry.match?.id) return true;
    return Date.now() - Number(entry.savedAt || 0) < 30 * 24 * 60 * 60 * 1000;
  }

  function metadataDiffers(source, target) {
    const convertedRating = convertRating(source.rating, source.site, target.site);
    return Boolean(
      (convertedRating && Number(target.rating || 0) !== convertedRating)
      || (source.tags && compactText(source.tags) !== compactText(target.tags))
      || (source.comment && compactText(source.comment) !== compactText(target.comment))
    );
  }

  function rowForExisting(source, target, direction, score, overwriteMetadata, twoWay = false) {
    const sameStatus = source.status === target.status;
    const metadataChanged = metadataDiffers(source, target);
    let action = 'noop';
    let reason = '目标站已有相同收藏';
    let selected = false;

    if (!sameStatus) {
      action = 'conflict';
      reason = twoWay
        ? `状态冲突：豆瓣为「${STATUS_META[source.site === 'douban' ? source.status : target.status].short}」，Bangumi 为「${STATUS_META[source.site === 'bangumi' ? source.status : target.status].short}」`
        : `目标站状态为「${STATUS_META[target.status].short}」，可手动选择以源站覆盖`;
    } else if (overwriteMetadata && metadataChanged) {
      action = 'update';
      reason = '评分、标签或短评不同';
      selected = !twoWay;
    }

    return {
      id: makeRowId('existing'),
      direction,
      source,
      target,
      existing: target,
      action,
      reason,
      confidence: score,
      selected,
      locked: twoWay && action !== 'noop',
      state: 'pending',
    };
  }

  function rowForSearch(source, targetSite, match, direction, cacheOnly = false) {
    if (!match?.candidate) {
      return {
        id: makeRowId('unmatched'),
        direction,
        source,
        target: null,
        existing: null,
        action: 'unmatched',
        reason: cacheOnly
          ? '零请求快照模式未命中匹配缓存'
          : '没有找到足够可靠的目标条目',
        confidence: 0,
        selected: false,
        locked: true,
        state: 'pending',
        targetSite,
      };
    }
    return {
      id: makeRowId('search'),
      direction,
      source,
      target: match.candidate,
      existing: null,
      action: match.autoAccept ? 'add' : 'review',
      reason: match.autoAccept ? '高置信度匹配' : '需要人工确认匹配',
      confidence: match.score,
      selected: match.autoAccept,
      locked: false,
      state: 'pending',
      targetSite,
    };
  }

  async function resolveMissingRows({
    items,
    targetSite,
    direction,
    mediaKey,
    bangumiHost,
    client,
    controller,
    onProgress,
    cache,
    allowSearch = true,
  }) {
    const rows = [];
    let pendingCacheWrites = 0;
    try {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        await controller.checkpoint();
        onProgress(`匹配 ${index + 1}/${items.length} · 《${item.title}》`);
        const key = cacheKey(item, targetSite, mediaKey);
        const cached = usableCachedMatch(cache[key]) ? cache[key] : null;
        let match = cached?.match || null;
        if (!cached && allowSearch) {
          match = targetSite === 'bangumi'
            ? await searchBangumi(item, mediaKey, bangumiHost, client, controller, onProgress)
            : await searchDouban(item, mediaKey, client, controller, onProgress);
          cache[key] = {
            source: sanitizeMatchSource(item, parseMatchCacheKey(key)),
            targetSite,
            match,
            savedAt: Date.now(),
          };
          pendingCacheWrites += 1;
          if (pendingCacheWrites >= 20) {
            writeMatchCache(cache);
            pendingCacheWrites = 0;
          }
        }
        rows.push(rowForSearch(item, targetSite, match, direction, !allowSearch && !cached));
      }
    } finally {
      if (pendingCacheWrites) writeMatchCache(cache);
    }
    return rows;
  }

  function reconcileResolvedRows(rows, targetItems, direction, overwriteMetadata, twoWay = false) {
    const targetsById = new Map(targetItems.map((item) => [String(item.id), item]));
    return rows.map((row) => {
      const existing = row.target?.id ? targetsById.get(String(row.target.id)) : null;
      if (!existing) return row;
      return rowForExisting(
        row.source,
        existing,
        twoWay ? 'two-way' : direction,
        Math.max(row.confidence || 0, scoreItems(row.source, existing)),
        twoWay ? false : overwriteMetadata,
        twoWay,
      );
    });
  }

  async function buildOneWayPlan({
    sourceItems,
    targetItems,
    sourceSite,
    mediaKey,
    bangumiHost,
    overwriteMetadata,
    client,
    controller,
    onProgress,
    cache,
    allowSearch = true,
  }) {
    const pairing = pairCollections(sourceItems, targetItems);
    const direction = sourceSite === 'douban' ? 'douban-bangumi' : 'bangumi-douban';
    const existingRows = pairing.pairs.map(({ left, right, score }) => (
      rowForExisting(left, right, direction, score, overwriteMetadata, false)
    ));
    const resolvedRows = await resolveMissingRows({
      items: pairing.leftUnmatched,
      targetSite: sourceSite === 'douban' ? 'bangumi' : 'douban',
      direction,
      mediaKey,
      bangumiHost,
      client,
      controller,
      onProgress,
      cache,
      allowSearch,
    });
    const missingRows = reconcileResolvedRows(
      resolvedRows,
      targetItems,
      direction,
      overwriteMetadata,
      false,
    );
    return [...existingRows, ...missingRows];
  }

  async function buildTwoWayPlan({
    doubanItems,
    bangumiItems,
    sourceStatuses,
    mediaKey,
    bangumiHost,
    overwriteMetadata,
    client,
    controller,
    onProgress,
    cache,
    allowSearch = true,
  }) {
    const pairing = pairCollections(doubanItems, bangumiItems);
    const existingRows = pairing.pairs
      .filter(({ left, right }) => sourceStatuses.includes(left.status) || sourceStatuses.includes(right.status))
      .map(({ left, right, score }) => (
        rowForExisting(left, right, 'two-way', score, false, true)
      ));
    const toBangumiResolved = await resolveMissingRows({
      items: pairing.leftUnmatched.filter((item) => sourceStatuses.includes(item.status)),
      targetSite: 'bangumi',
      direction: 'douban-bangumi',
      mediaKey,
      bangumiHost,
      client,
      controller,
      onProgress,
      cache,
      allowSearch,
    });
    const toDoubanResolved = await resolveMissingRows({
      items: pairing.rightUnmatched.filter((item) => sourceStatuses.includes(item.status)),
      targetSite: 'douban',
      direction: 'bangumi-douban',
      mediaKey,
      bangumiHost,
      client,
      controller,
      onProgress,
      cache,
      allowSearch,
    });
    const toBangumi = reconcileResolvedRows(
      toBangumiResolved,
      bangumiItems,
      'douban-bangumi',
      false,
      true,
    );
    const toDouban = reconcileResolvedRows(
      toDoubanResolved,
      doubanItems,
      'bangumi-douban',
      false,
      true,
    );
    return deduplicatePlanRows([...existingRows, ...toBangumi, ...toDouban]);
  }

  function deduplicatePlanRows(rows) {
    const result = [];
    const indexesByPair = new Map();
    rows.forEach((row) => {
      const target = row.existing || row.target;
      const doubanItem = row.source?.site === 'douban'
        ? row.source
        : target?.site === 'douban'
          ? target
          : null;
      const bangumiItem = row.source?.site === 'bangumi'
        ? row.source
        : target?.site === 'bangumi'
          ? target
          : null;
      const key = doubanItem?.id && bangumiItem?.id
        ? `douban:${doubanItem.id}|bangumi:${bangumiItem.id}`
        : '';
      if (!key || !indexesByPair.has(key)) {
        if (key) indexesByPair.set(key, result.length);
        result.push(row);
        return;
      }
      const existingIndex = indexesByPair.get(key);
      if ((row.confidence || 0) > (result[existingIndex].confidence || 0)) {
        result[existingIndex] = row;
      }
    });
    return result;
  }

  function updateFormParams(form, operation, targetSite, overwriteMetadata) {
    const params = formToSearchParams(form);
    const source = operation.source;
    if (targetSite === 'bangumi') {
      setParam(params, 'interest', STATUS_META[source.status].bangumiId);
    } else {
      setParam(params, 'interest', source.status);
    }

    const shouldCopyMetadata = !operation.existing || overwriteMetadata;
    if (shouldCopyMetadata) {
      const rating = convertRating(source.rating, source.site, targetSite);
      if (rating) setParam(params, 'rating', rating);
      else if (!operation.existing) params.delete('rating');
      setParam(params, 'tags', source.tags || '');
      setParam(params, 'comment', source.comment || '');
    }
    params.delete('share-shuo');
    return params;
  }

  function getDoubanCsrfToken() {
    if (!/(?:^|\.)douban\.com$/i.test(location.hostname)) return '';
    const match = document.cookie.match(/(?:^|;\s*)ck=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  }

  async function fetchAuthenticatedUserId(site, context) {
    const { client, controller, bangumiHost } = context;
    if (site === 'douban') {
      const response = await client.request('https://www.douban.com/mine/', {}, controller);
      const finalUrlId = parseDoubanUserId(response.finalUrl);
      if (finalUrlId) return finalUrlId;
      const doc = parseHtml(response.text);
      const profileLink = doc.querySelector(
        'link[rel="canonical"][href*="douban.com/people/"], #db-usr-profile a[href*="douban.com/people/"]',
      );
      return parseDoubanUserId(profileLink?.getAttribute('href') || '');
    }

    const response = await client.request(`https://${bangumiHost}/`, {}, controller);
    const doc = parseHtml(response.text);
    const profileLink = doc.querySelector(
      '#dock li.first a[href*="/user/"], #dock a[title="时光机"][href*="/user/"]',
    );
    return parseBangumiProfile(profileLink?.getAttribute('href') || '').userId;
  }

  async function verifyTargetAccounts(selectedRows, profiles, context) {
    const targetSites = new Set(selectedRows.map((row) => (
      row.direction === 'douban-bangumi' ? 'bangumi' : 'douban'
    )));
    const verified = {};

    for (const site of targetSites) {
      const authenticatedUserId = await fetchAuthenticatedUserId(site, context);
      if (!authenticatedUserId) {
        throw new Error(`无法确认 ${site === 'douban' ? '豆瓣' : 'Bangumi'} 当前登录账号，已在写入前停止`);
      }
      const configuredUserId = site === 'douban'
        ? profiles.doubanUserId
        : profiles.bangumiUserId;
      if (authenticatedUserId !== configuredUserId) {
        throw new Error(
          `${site === 'douban' ? '豆瓣' : 'Bangumi'} 当前登录账号（${authenticatedUserId}）`
          + `与目标主页（${configuredUserId}）不一致，已停止写入`,
        );
      }
      verified[site] = authenticatedUserId;
    }
    return verified;
  }

  async function writeBangumiCollection(operation, context) {
    const { bangumiHost, client, controller, overwriteMetadata } = context;
    const subjectId = operation.target?.id || operation.existing?.id;
    if (!subjectId) throw new Error('缺少 Bangumi 条目 ID');
    const formUrl = `https://${bangumiHost}/update/${encodeURIComponent(subjectId)}`;
    const response = await client.request(formUrl, {}, controller);
    const doc = parseHtml(response.text);
    const form = doc.querySelector('#collectBoxForm');
    if (!form) throw new Error('未找到 Bangumi 收藏表单，请确认登录状态');
    const action = absoluteUrl(form.getAttribute('action') || formUrl, formUrl);
    const params = updateFormParams(form, operation, 'bangumi', overwriteMetadata);
    if (!params.has('referer')) params.set('referer', 'ajax');
    params.set('update', '保存');
    const result = await client.request(action, {
      method: 'POST',
      data: params.toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    }, controller);
    const responseText = readablePageText(parseHtml(result.text)).slice(0, 300);
    if (/登录|login/i.test(result.finalUrl) || /error|错误|失败/i.test(responseText)) {
      throw new Error('Bangumi 未确认保存成功');
    }
  }

  function buildDoubanGameParams(payload, operation, overwriteMetadata, csrfToken) {
    if (!csrfToken) {
      throw new Error('同步到豆瓣游戏需要从已登录的豆瓣页面执行，以安全读取当前页面的防伪令牌');
    }
    const shouldCopyMetadata = !operation.existing || overwriteMetadata;
    const sourceRating = convertRating(operation.source.rating, operation.source.site, 'douban');
    return new URLSearchParams({
      ck: csrfToken,
      interest: operation.source.status,
      rating: shouldCopyMetadata
        ? (sourceRating ? String(sourceRating) : '')
        : String(payload.rating || ''),
      tags: shouldCopyMetadata
        ? (operation.source.tags || '')
        : (payload.selected_tags || ''),
      comment: shouldCopyMetadata
        ? (operation.source.comment || '')
        : (payload.comment || ''),
      platforms: Array.isArray(payload.selected_platforms)
        ? payload.selected_platforms.join(',')
        : String(payload.selected_platforms || ''),
      'share-shuo': '0',
    });
  }

  async function writeDoubanCollection(operation, context) {
    const { client, controller, overwriteMetadata, mediaKey } = context;
    const media = MEDIA_META[mediaKey];
    const subjectId = operation.target?.id || operation.existing?.id;
    if (!subjectId) throw new Error('缺少豆瓣条目 ID');

    const formUrl = media.doubanType === 'game'
      ? `https://www.douban.com/j/ilmen/thing/${encodeURIComponent(subjectId)}/interest`
      : `https://${media.doubanHost}/j/subject/${encodeURIComponent(subjectId)}/interest?interest=${encodeURIComponent(operation.source.status)}`;
    const sourceRating = convertRating(operation.source.rating, operation.source.site, 'douban');
    const readUrl = media.doubanType === 'game'
      ? `${formUrl}?${new URLSearchParams({
        interest: operation.source.status,
        rating: sourceRating ? String(sourceRating) : '',
      })}`
      : formUrl;
    const response = await client.request(readUrl, {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    }, controller);

    let action = formUrl;
    let params;
    if (media.doubanType === 'game') {
      let payload;
      try {
        payload = JSON.parse(response.text);
      } catch (_error) {
        throw new Error('豆瓣游戏收藏响应格式异常');
      }
      if (payload.r) throw new Error(payload.msg || '豆瓣拒绝读取游戏收藏');
      const csrfToken = getDoubanCsrfToken();
      params = buildDoubanGameParams(payload, operation, overwriteMetadata, csrfToken);
    } else {
      let payload;
      try {
        payload = JSON.parse(response.text);
      } catch (_error) {
        throw new Error('豆瓣收藏表单响应格式异常');
      }
      if (payload.r) throw new Error(payload.msg || '豆瓣拒绝读取收藏表单');
      const doc = parseHtml(payload.html || '');
      const form = doc.querySelector('form');
      if (!form) throw new Error('未找到豆瓣收藏表单，请确认登录状态');
      action = absoluteUrl(form.getAttribute('action') || formUrl, formUrl);
      params = updateFormParams(form, operation, 'douban', overwriteMetadata);
    }
    const result = await client.request(action, {
      method: 'POST',
      data: params.toString(),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
      },
    }, controller);
    const shortResponse = result.text.trim().startsWith('{')
      ? compactText(result.text).slice(0, 500)
      : readablePageText(parseHtml(result.text)).slice(0, 500);
    try {
      const payload = JSON.parse(result.text);
      if (payload.r) throw new Error(payload.msg || '豆瓣返回保存失败');
    } catch (error) {
      if (error instanceof SyntaxError) {
        // 豆瓣的影视、书籍和音乐表单成功时可能返回 HTML。
      } else {
        throw error;
      }
    }
    if (/登录豆瓣|验证码|异常请求|失败|error/i.test(shortResponse)) {
      throw new Error('豆瓣未确认保存成功');
    }
  }

  function actionLabel(row) {
    const labels = {
      add: '新增',
      update: '更新资料',
      conflict: '状态冲突',
      review: '待确认',
      unmatched: '未匹配',
      noop: '无需操作',
    };
    return labels[row.action] || row.action;
  }

  function directionLabel(direction) {
    if (direction === 'douban-bangumi') return '豆瓣 → Bangumi';
    if (direction === 'bangumi-douban') return 'Bangumi → 豆瓣';
    return '双向对照';
  }

  function summarizePlan(rows) {
    const summary = {
      total: rows.length,
      add: 0,
      update: 0,
      conflict: 0,
      review: 0,
      unmatched: 0,
      noop: 0,
      selected: 0,
    };
    rows.forEach((row) => {
      if (Object.hasOwn(summary, row.action)) summary[row.action] += 1;
      if (row.selected) summary.selected += 1;
    });
    return summary;
  }

  function makePreviewFingerprint(config) {
    const bangumi = parseBangumiProfile(config.bangumiProfile);
    return JSON.stringify({
      doubanUserId: parseDoubanUserId(config.doubanProfile),
      bangumiUserId: bangumi.userId,
      bangumiHost: bangumi.host,
      direction: config.direction,
      media: config.media,
      statuses: [...(config.statuses || [])].sort(),
      previewMode: config.previewMode || DEFAULT_CONFIG.previewMode,
      overwriteMetadata: Boolean(config.overwriteMetadata),
    });
  }

  const TEST_EXPORTS = {
    normalizeTitle,
    diceSimilarity,
    scoreItems,
    pairCollections,
    chooseSearchCandidate,
    convertRating,
    parseDoubanUserId,
    parseBangumiProfile,
    doubanCollectionUrl,
    bangumiCollectionUrl,
    summarizePlan,
    paginateRows,
    metadataDiffers,
    deduplicatePlanRows,
    makePreviewFingerprint,
    parseMatchCacheKey,
    normalizeMatchCacheEntry,
    createMatchCacheExport,
    parseMatchCacheExport,
    mergeMatchCaches,
    makeCollectionScope,
    snapshotScopeKey,
    collectionPageSignature,
    createCollectionSnapshot,
    normalizeCollectionSnapshot,
    snapshotCoversScope,
    createCollectionSnapshotExport,
    parseCollectionSnapshotExport,
    mergeCollectionSnapshotStores,
    requestUrlForLog,
    buildDoubanGameParams,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TEST_EXPORTS;
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  class SyncApp {
    constructor() {
      this.config = { ...DEFAULT_CONFIG, ...getStorageValue(STORAGE_CONFIG, {}) };
      this.config.statuses = Array.isArray(this.config.statuses)
        ? this.config.statuses.filter((status) => COMMON_STATUSES.includes(status))
        : [...COMMON_STATUSES];
      if (!this.config.statuses.length) this.config.statuses = [...COMMON_STATUSES];
      if (!['full', 'quick', 'snapshot'].includes(this.config.previewMode)) {
        this.config.previewMode = DEFAULT_CONFIG.previewMode;
      }
      this.plan = [];
      this.controller = null;
      this.executing = false;
      this.filter = 'all';
      this.page = 1;
      this.previewFingerprint = '';
      this.previewVerified = false;
      this.previewSnapshotRefs = [];
      this.previewReferencesCurrent = false;
      this.previewOriginText = '';
      this.pendingCacheImport = null;
      this.pendingSnapshotImport = null;
      this.host = null;
      this.shadow = null;
      this.elements = {};
      this.customSelects = new Map();
      this.detectProfiles();
    }

    detectProfiles() {
      const currentUrl = location.href;
      if (!this.config.doubanProfile && /douban\.com/i.test(location.hostname)) {
        const match = currentUrl.match(/douban\.com\/people\/([^/?#]+)/i)
          || Array.from(document.querySelectorAll('a[href*="douban.com/people/"]'))
            .map((link) => link.href.match(/douban\.com\/people\/([^/?#]+)/i))
            .find(Boolean);
        if (match?.[1]) this.config.doubanProfile = `https://www.douban.com/people/${match[1]}/`;
      }
      if (!this.config.bangumiProfile && /(?:bangumi\.tv|bgm\.tv|chii\.in)$/i.test(location.hostname)) {
        const match = currentUrl.match(/(?:bangumi\.tv|bgm\.tv|chii\.in)\/user\/([^/?#]+)/i)
          || currentUrl.match(/\/list\/([^/?#]+)/i)
          || Array.from(document.querySelectorAll('a[href^="/user/"]'))
            .map((link) => link.getAttribute('href')?.match(/^\/user\/([^/?#]+)/i))
            .find(Boolean);
        if (match?.[1]) this.config.bangumiProfile = `https://${location.hostname}/user/${match[1]}`;
      }
      this.saveConfig();
    }

    saveConfig() {
      setStorageValue(STORAGE_CONFIG, this.config);
    }

    mount() {
      if (document.getElementById('dbbs-root')) return;
      this.host = document.createElement('div');
      this.host.id = 'dbbs-root';
      document.documentElement.appendChild(this.host);
      this.shadow = this.host.attachShadow({ mode: 'open' });
      this.shadow.innerHTML = this.template();
      this.collectElements();
      this.enhanceSelects();
      this.bindEvents();
      this.renderConfig();
      this.renderPlan();
    }

    template() {
      return `
        <style>
          :host {
            --dbbs-ink: #252523;
            --dbbs-muted: #6d6c68;
            --dbbs-border: #dedbd3;
            --dbbs-paper: #fffefa;
            --dbbs-soft: #f5f2e9;
            --dbbs-green: #18794e;
            --dbbs-coral: #dc5a45;
            --dbbs-blue: #2867b2;
            all: initial;
            color: var(--dbbs-ink);
            font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI",
              "PingFang SC", "Microsoft YaHei", sans-serif;
          }
          *, *::before, *::after { box-sizing: border-box; }
          button, input, select { font: inherit; }
          button { cursor: pointer; }
          a { color: var(--dbbs-blue); }
          .launcher {
            position: fixed;
            z-index: 2147483600;
            right: 22px;
            bottom: 22px;
            display: inline-flex;
            align-items: center;
            gap: 9px;
            min-height: 46px;
            padding: 0 17px;
            border: 1px solid rgba(255,255,255,.5);
            border-radius: 999px;
            background: #252523;
            color: white;
            box-shadow: 0 12px 35px rgba(26, 25, 22, .24);
            font-weight: 700;
            letter-spacing: .01em;
          }
          .launcher:hover { transform: translateY(-1px); background: #111; }
          .launcher svg { width: 19px; height: 19px; fill: none; stroke: currentColor; stroke-width: 2; }
          .overlay {
            position: fixed;
            z-index: 2147483601;
            inset: 0;
            display: none;
            place-items: center;
            padding: 20px;
            background: rgba(25, 25, 23, .66);
          }
          .overlay.open { display: grid; }
          .dialog {
            width: min(1160px, 100%);
            max-height: min(900px, calc(100vh - 40px));
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border: 1px solid rgba(255,255,255,.65);
            border-radius: 22px;
            background:
              radial-gradient(circle at 100% 0, rgba(220,90,69,.10), transparent 28%),
              var(--dbbs-paper);
            box-shadow: 0 30px 90px rgba(0,0,0,.30);
          }
          .header {
            display: flex;
            justify-content: space-between;
            gap: 16px;
            padding: 22px 24px 17px;
            border-bottom: 1px solid var(--dbbs-border);
          }
          h2 { margin: 0; font-size: 24px; line-height: 1.25; }
          .icon-button {
            width: 38px;
            height: 38px;
            border: 0;
            border-radius: 10px;
            background: transparent;
            color: var(--dbbs-muted);
            font-size: 24px;
          }
          .icon-button:hover { background: var(--dbbs-soft); color: var(--dbbs-ink); }
          .scroll { overflow: auto; padding: 20px 24px 0; }
          .settings {
            display: grid;
            grid-template-columns: repeat(12, minmax(0, 1fr));
            gap: 14px;
            padding: 17px;
            border: 1px solid var(--dbbs-border);
            border-radius: 16px;
            background: rgba(255,255,255,.72);
          }
          .field { grid-column: span 4; min-width: 0; }
          .field.wide { grid-column: span 6; }
          .field.full { grid-column: 1 / -1; }
          label, .field-label {
            display: block;
            margin-bottom: 6px;
            color: #4f4e4a;
            font-size: 12px;
            font-weight: 750;
          }
          input[type="text"], input[type="number"], select {
            width: 100%;
            min-height: 40px;
            border: 1px solid #cbc7bd;
            border-radius: 10px;
            padding: 0 11px;
            outline: none;
            background: white;
            color: var(--dbbs-ink);
          }
          input:focus, select:focus { border-color: #77736a; box-shadow: 0 0 0 3px rgba(37,37,35,.08); }
          select.native-select {
            position: absolute;
            width: 1px;
            height: 1px;
            min-height: 0;
            margin: -1px;
            padding: 0;
            border: 0;
            clip-path: inset(50%);
            opacity: 0;
            pointer-events: none;
          }
          .custom-select {
            position: relative;
            width: 100%;
          }
          .custom-select.open { z-index: 20; }
          .select-trigger {
            width: 100%;
            min-height: 40px;
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: 12px;
            padding: 0 12px;
            border: 1px solid #cbc7bd;
            border-radius: 10px;
            outline: none;
            background: #fff;
            color: var(--dbbs-ink);
            text-align: left;
            transition: border-color .14s ease, box-shadow .14s ease, background .14s ease;
          }
          .select-trigger:hover:not(:disabled) {
            border-color: #aaa69c;
            background: #fffefa;
          }
          .select-trigger:focus-visible,
          .select-trigger[aria-expanded="true"] {
            border-color: #77736a;
            box-shadow: 0 0 0 3px rgba(37,37,35,.08);
          }
          .select-trigger:disabled {
            cursor: not-allowed;
            opacity: .55;
          }
          .select-value {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .select-chevron {
            width: 16px;
            height: 16px;
            fill: none;
            stroke: currentColor;
            stroke-linecap: round;
            stroke-linejoin: round;
            stroke-width: 1.8;
            transition: transform .14s ease;
          }
          .select-trigger[aria-expanded="true"] .select-chevron {
            transform: rotate(180deg);
          }
          .select-menu {
            position: absolute;
            top: calc(100% + 7px);
            left: 0;
            width: min(100%, 520px);
            max-height: min(260px, 40vh);
            display: grid;
            gap: 2px;
            overflow: auto;
            padding: 6px;
            border: 1px solid #d5d1c7;
            border-radius: 12px;
            background: #fffefa;
            box-shadow: 0 18px 44px rgba(38, 35, 29, .18), 0 3px 10px rgba(38, 35, 29, .08);
          }
          .select-menu[hidden] { display: none; }
          .select-option {
            width: 100%;
            min-height: 36px;
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: 12px;
            padding: 8px 10px;
            border: 0;
            border-radius: 8px;
            outline: none;
            background: transparent;
            color: var(--dbbs-ink);
            text-align: left;
          }
          .select-option:hover,
          .select-option:focus-visible {
            background: #f1eee5;
          }
          .select-option[aria-selected="true"] {
            background: #e8f4ed;
            color: #176642;
            font-weight: 750;
          }
          .select-option[aria-selected="true"]::after {
            content: "✓";
            font-size: 13px;
            font-weight: 850;
          }
          .checks { display: flex; flex-wrap: wrap; gap: 8px 14px; padding-top: 8px; }
          .check { display: inline-flex; align-items: center; gap: 6px; color: var(--dbbs-ink); font-size: 13px; }
          .check input { accent-color: var(--dbbs-green); }
          .field-hint { display: block; margin-top: 6px; color: var(--dbbs-muted); font-size: 11px; line-height: 1.45; }
          .note {
            display: flex;
            gap: 9px;
            align-items: flex-start;
            margin-top: 14px;
            padding: 11px 13px;
            border-radius: 11px;
            background: #edf7f1;
            color: #285c44;
            font-size: 12px;
            line-height: 1.5;
          }
          .cache-panel {
            margin-top: 14px;
            padding: 15px;
            border: 1px solid var(--dbbs-border);
            border-radius: 14px;
            background: rgba(255,255,255,.62);
          }
          .cache-head {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 14px;
            margin-bottom: 12px;
          }
          .cache-head strong { display: block; font-size: 14px; }
          .cache-status {
            margin-top: 3px;
            color: var(--dbbs-muted);
            font-size: 11px;
            line-height: 1.45;
          }
          .cache-groups {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            gap: 9px;
          }
          .cache-group {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            min-width: 0;
            padding: 11px 12px;
            border: 1px solid var(--dbbs-border);
            border-radius: 11px;
            background: var(--dbbs-paper);
          }
          .cache-group-info { min-width: 92px; }
          .cache-kind {
            display: block;
            color: var(--dbbs-muted);
            font-size: 10px;
            font-weight: 750;
            letter-spacing: .04em;
          }
          .cache-count {
            display: block;
            margin-top: 2px;
            font-size: 17px;
            line-height: 1.2;
          }
          .cache-group-actions {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 5px;
          }
          .cache-panel .cache-group .button {
            min-height: 31px;
            padding: 0 10px;
            border-radius: 8px;
            font-size: 11px;
          }
          .cache-panel .cache-group .cache-clear {
            border-color: transparent;
            background: transparent;
            color: var(--dbbs-muted);
          }
          .cache-panel .cache-group .cache-clear:hover:not(:disabled) {
            border-color: #ebc1b9;
            background: #fff3f0;
            color: #a34232;
          }
          .cache-current-status {
            margin-top: 10px;
            padding-top: 9px;
            border-top: 1px solid var(--dbbs-border);
            color: var(--dbbs-muted);
            font-size: 11px;
            line-height: 1.45;
          }
          .cache-import-confirm, .snapshot-import-confirm {
            display: none;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            margin-top: 10px;
            padding: 11px 12px;
            border: 1px solid #ecd7a6;
            border-radius: 11px;
            background: #fff5dd;
            color: #725218;
            font-size: 11px;
          }
          .cache-import-confirm.visible, .snapshot-import-confirm.visible { display: flex; }
          .cache-import-copy { min-width: 0; }
          .cache-import-copy strong {
            display: block;
            color: #5e4212;
            font-size: 12px;
          }
          .cache-import-filename {
            display: block;
            max-width: 620px;
            margin-top: 2px;
            overflow: hidden;
            color: #8b6b2e;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .cache-import-text { display: block; margin-top: 3px; line-height: 1.45; }
          .cache-import-actions { flex: 0 0 auto; }
          .cache-panel .button.cache-confirm {
            border-color: #725218;
            background: #725218;
            color: white;
          }
          .cache-panel .button.cache-confirm:hover:not(:disabled) {
            border-color: #5e4212;
            background: #5e4212;
          }
          .preview-origin {
            display: none;
            margin: 0 0 12px;
            padding: 9px 11px;
            border: 1px solid #d8d4ca;
            border-radius: 10px;
            background: #f7f4ec;
            color: var(--dbbs-muted);
            font-size: 11px;
          }
          .preview-origin.visible { display: block; }
          .preview-origin.unverified { border-color: #e6c68d; background: #fff5dd; color: #725218; }
          .toolbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            margin: 16px 0;
          }
          .button-row { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; }
          .button {
            min-height: 40px;
            padding: 0 15px;
            border: 1px solid #c8c4ba;
            border-radius: 10px;
            background: white;
            color: var(--dbbs-ink);
            font-weight: 720;
          }
          .button:hover:not(:disabled) { border-color: #8c887e; background: #faf8f1; }
          .button.primary { border-color: var(--dbbs-green); background: var(--dbbs-green); color: white; }
          .button.danger { border-color: var(--dbbs-coral); background: var(--dbbs-coral); color: white; }
          .button.primary:hover:not(:disabled) {
            border-color: #12633f;
            background: #12633f;
            color: white;
          }
          .button.danger:hover:not(:disabled) {
            border-color: #bd4937;
            background: #bd4937;
            color: white;
          }
          .button.subtle { min-height: 34px; padding: 0 11px; font-size: 12px; }
          .toolbar-actions .button,
          .footer-actions .button {
            min-height: 40px;
            padding: 0 15px;
            border-radius: 10px;
            font-size: 13px;
            line-height: 1;
            white-space: nowrap;
          }
          .toolbar-actions .preview,
          .footer-actions .execute { min-width: 148px; }
          .toolbar-actions .cancel-scan,
          .footer-actions .pause,
          .footer-actions .stop { min-width: 72px; }
          .toolbar-actions .export { min-width: 124px; }
          .button:disabled { cursor: not-allowed; opacity: .48; }
          .progress-wrap { display: none; flex: 1; min-width: 260px; }
          .progress-wrap.visible { display: block; }
          .progress-line { height: 5px; overflow: hidden; border-radius: 9px; background: #e5e1d8; }
          .progress-line::after {
            content: "";
            display: block;
            width: 34%;
            height: 100%;
            border-radius: inherit;
            background: var(--dbbs-coral);
            animation: dbbs-slide 1.1s ease-in-out infinite alternate;
          }
          @keyframes dbbs-slide { from { transform: translateX(-15%); } to { transform: translateX(210%); } }
          .progress-text { margin-top: 7px; color: var(--dbbs-muted); font-size: 12px; }
          .summary {
            display: none;
            grid-template-columns: repeat(6, minmax(90px, 1fr));
            gap: 9px;
            margin-bottom: 14px;
          }
          .summary.visible { display: grid; }
          .stat { padding: 12px; border: 1px solid var(--dbbs-border); border-radius: 12px; background: white; }
          .stat strong { display: block; font-size: 20px; }
          .stat span { color: var(--dbbs-muted); font-size: 11px; }
          .filters { display: none; gap: 7px; flex-wrap: wrap; margin-bottom: 10px; }
          .filters.visible { display: flex; }
          .filter {
            min-height: 30px;
            padding: 0 10px;
            border: 1px solid var(--dbbs-border);
            border-radius: 999px;
            background: white;
            color: var(--dbbs-muted);
            font-size: 12px;
          }
          .filter.active { border-color: var(--dbbs-ink); background: var(--dbbs-ink); color: white; }
          .table-wrap {
            display: none;
            max-height: 390px;
            overflow: auto;
            border: 1px solid var(--dbbs-border);
            border-radius: 14px;
            background: white;
            contain: layout paint;
          }
          .table-wrap.visible { display: block; }
          table {
            width: 100%;
            min-width: 820px;
            table-layout: fixed;
            border-collapse: collapse;
            font-size: 12px;
          }
          thead { position: sticky; top: 0; z-index: 1; background: #f4f1e8; }
          th, td { padding: 10px 9px; border-bottom: 1px solid #ebe8e0; text-align: left; vertical-align: top; }
          th { color: #57554f; font-size: 11px; white-space: nowrap; }
          th:nth-child(1) { width: 44px; }
          th:nth-child(2) { width: 120px; }
          th:nth-child(5) { width: 132px; }
          th:nth-child(6) { width: 72px; }
          tbody tr:last-child td { border-bottom: 0; }
          tbody tr[data-state="success"] { background: #eff9f3; }
          tbody tr[data-state="error"] { background: #fff1ef; }
          .title-cell { min-width: 0; overflow-wrap: anywhere; }
          .title-cell a { color: inherit; font-weight: 700; text-decoration: none; }
          .title-cell a:hover { text-decoration: underline; }
          .meta { margin-top: 4px; color: var(--dbbs-muted); line-height: 1.35; }
          .badge {
            display: inline-flex;
            align-items: center;
            min-height: 23px;
            padding: 0 8px;
            border-radius: 999px;
            background: var(--dbbs-soft);
            color: #56544e;
            font-size: 11px;
            font-weight: 750;
            white-space: nowrap;
          }
          .badge.add { background: #e9f6ee; color: #176840; }
          .badge.conflict, .badge.review { background: #fff3dc; color: #8d5c00; }
          .badge.unmatched { background: #f4eeee; color: #86504b; }
          .confidence { font-variant-numeric: tabular-nums; white-space: nowrap; }
          .manual { display: flex; gap: 5px; margin-top: 7px; }
          .manual input { min-height: 28px; width: 105px; padding: 0 7px; font-size: 11px; }
          .manual button { min-height: 28px; padding: 0 8px; border: 0; border-radius: 7px; background: var(--dbbs-ink); color: white; font-size: 11px; }
          .pagination {
            display: none;
            align-items: center;
            justify-content: flex-end;
            gap: 10px;
            margin-top: 10px;
          }
          .pagination.visible { display: flex; }
          .page-status {
            min-width: 150px;
            color: var(--dbbs-muted);
            font-size: 12px;
            text-align: center;
          }
          .footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding: 16px 24px 20px;
            border-top: 1px solid var(--dbbs-border);
            background: rgba(255,254,250,.96);
          }
          .footer-note { color: var(--dbbs-muted); font-size: 12px; }
          .log {
            display: none;
            margin: 12px 0 0;
            padding: 10px 12px;
            max-height: 120px;
            overflow: auto;
            border-radius: 10px;
            background: #272724;
            color: #e9e6dc;
            font: 11px/1.55 ui-monospace, SFMono-Regular, Consolas, monospace;
            white-space: pre-wrap;
          }
          .log.visible { display: block; }
          .confirm {
            display: none;
            margin: 12px 0 0;
            padding: 14px;
            border: 1px solid #ebc1b9;
            border-radius: 12px;
            background: #fff3f0;
          }
          .confirm.visible { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
          .confirm strong { display: block; font-size: 13px; }
          .confirm span { color: #77544e; font-size: 12px; }
          @media (max-width: 800px) {
            .overlay { padding: 8px; }
            .dialog { max-height: calc(100vh - 16px); border-radius: 14px; }
            .header, .scroll, .footer { padding-left: 14px; padding-right: 14px; }
            .field, .field.wide { grid-column: 1 / -1; }
            .summary { grid-template-columns: repeat(3, 1fr); }
            .cache-groups { grid-template-columns: 1fr; }
            .cache-import-confirm, .snapshot-import-confirm {
              align-items: stretch;
              flex-direction: column;
            }
            .cache-import-actions { justify-content: flex-end; }
            .footer { align-items: flex-start; flex-direction: column; }
          }
          @media (max-width: 520px) {
            .cache-group { align-items: flex-start; flex-direction: column; }
            .cache-group-actions { justify-content: flex-start; width: 100%; }
            .cache-import-filename { max-width: calc(100vw - 70px); }
          }
          @media (prefers-reduced-motion: reduce) {
            .select-trigger, .select-chevron { transition: none; }
          }
          @media (prefers-color-scheme: dark) {
            :host {
              --dbbs-ink: #f2efe7;
              --dbbs-muted: #aaa69c;
              --dbbs-border: #4a4843;
              --dbbs-paper: #222220;
              --dbbs-soft: #34332f;
            }
            .dialog { border-color: #4d4a44; }
            .settings, .cache-panel, .stat, input[type="text"], input[type="number"], select, .button, .filter, .table-wrap {
              background: #2b2a27;
              color: var(--dbbs-ink);
            }
            .select-trigger, .select-menu {
              border-color: #555149;
              background: #2b2a27;
              color: var(--dbbs-ink);
            }
            .select-trigger:hover:not(:disabled) { border-color: #716c62; background: #302f2c; }
            .select-option:hover, .select-option:focus-visible { background: #393732; }
            .select-option[aria-selected="true"] { background: #20372b; color: #bde5cd; }
            label, .field-label, th { color: #d4d0c7; }
            thead { background: #34322e; }
            th, td { border-bottom-color: #44413c; }
            .note { background: #20372b; color: #bde5cd; }
            .cache-import-confirm, .snapshot-import-confirm, .preview-origin.unverified {
              background: #493b22;
              color: #efd59b;
            }
            .cache-import-copy strong { color: #f2d99e; }
            .cache-import-filename { color: #cdb77f; }
            .cache-panel .cache-group .cache-clear:hover:not(:disabled) {
              border-color: #785047;
              background: #412b27;
              color: #efb7ad;
            }
            .preview-origin { background: #302f2b; }
            .confirm { background: #412b27; border-color: #785047; }
            .confirm span { color: #e2b8b0; }
          }
        </style>
        <button class="launcher" type="button" aria-label="打开豆瓣与 Bangumi 收藏同步助手">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17 2l4 4-4 4"></path><path d="M3 11V9a3 3 0 0 1 3-3h15"></path>
            <path d="M7 22l-4-4 4-4"></path><path d="M21 13v2a3 3 0 0 1-3 3H3"></path>
          </svg>
          同步收藏
        </button>
        <div class="overlay" role="dialog" aria-modal="true" aria-labelledby="dbbs-title">
          <section class="dialog">
            <header class="header">
              <div>
                <h2 id="dbbs-title">豆瓣 ↔ Bangumi 收藏同步</h2>
              </div>
              <button class="icon-button close" type="button" aria-label="关闭">×</button>
            </header>
            <div class="scroll">
              <section class="settings">
                <div class="field wide">
                  <label for="dbbs-douban-profile">豆瓣主页 URL 或用户 ID</label>
                  <input id="dbbs-douban-profile" name="doubanProfile" type="text" placeholder="https://www.douban.com/people/..." autocomplete="off">
                </div>
                <div class="field wide">
                  <label for="dbbs-bangumi-profile">Bangumi 主页 URL 或用户 ID</label>
                  <input id="dbbs-bangumi-profile" name="bangumiProfile" type="text" placeholder="https://bangumi.tv/user/..." autocomplete="off">
                </div>
                <div class="field">
                  <label for="dbbs-direction">同步方向</label>
                  <select id="dbbs-direction" name="direction">
                    <option value="douban-bangumi">豆瓣 → Bangumi</option>
                    <option value="bangumi-douban">Bangumi → 豆瓣</option>
                    <option value="two-way">双向合并（只补缺失）</option>
                  </select>
                </div>
                <div class="field">
                  <label for="dbbs-media">收藏类型</label>
                  <select id="dbbs-media" name="media">
                    ${Object.entries(MEDIA_META).map(([key, meta]) => `<option value="${key}">${meta.label}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="dbbs-delay">写入间隔（秒）</label>
                  <input id="dbbs-delay" name="writeDelaySeconds" type="number" min="2" max="30" step="0.5">
                </div>
                <div class="field wide">
                  <span class="field-label">同步状态</span>
                  <div class="checks">
                    <label class="check"><input type="checkbox" name="status" value="wish"> 想</label>
                    <label class="check"><input type="checkbox" name="status" value="do"> 进行中</label>
                    <label class="check"><input type="checkbox" name="status" value="collect"> 完成</label>
                  </div>
                </div>
                <div class="field wide">
                  <span class="field-label">已有条目策略</span>
                  <label class="check">
                    <input type="checkbox" name="overwriteMetadata">
                    源站覆盖已有评分、标签和短评
                  </label>
                </div>
                <div class="field full">
                  <label for="dbbs-preview-mode">预览数据来源</label>
                  <select id="dbbs-preview-mode" name="previewMode">
                    <option value="quick">快速校验后复用快照（推荐）</option>
                    <option value="full">完整扫描并刷新快照</option>
                    <option value="snapshot">直接使用快照（0 请求，仅预览）</option>
                  </select>
                  <span class="field-hint">快速模式只读取各状态第一页并核对分页；发现变化时仅重新扫描变化的站点。</span>
                </div>
              </section>
              <div class="note">
                <span aria-hidden="true">✓</span>
                <span>不会删除收藏。双向模式不会自动覆盖状态冲突；Bangumi 的“搁置/抛弃”不会映射到豆瓣。</span>
              </div>
              <section class="cache-panel" aria-label="缓存管理">
                <div class="cache-head">
                  <div>
                    <strong>缓存管理</strong>
                    <div class="cache-status">分别备份匹配关系和收藏扫描结果，导入前会先预览合并变化。</div>
                  </div>
                </div>
                <div class="cache-groups">
                  <div class="cache-group">
                    <div class="cache-group-info">
                      <span class="cache-kind">匹配缓存</span>
                      <strong class="cache-match-count">0 条</strong>
                    </div>
                    <div class="cache-group-actions">
                      <button class="button subtle export-cache" type="button">导出</button>
                      <button class="button subtle import-cache" type="button">导入</button>
                      <button class="button subtle cache-clear clear-cache" type="button">清除</button>
                    </div>
                  </div>
                  <div class="cache-group">
                    <div class="cache-group-info">
                      <span class="cache-kind">收藏快照</span>
                      <strong class="cache-snapshot-count">0 份</strong>
                    </div>
                    <div class="cache-group-actions">
                      <button class="button subtle export-snapshots" type="button">导出</button>
                      <button class="button subtle import-snapshots" type="button">导入</button>
                      <button class="button subtle cache-clear clear-snapshots" type="button">清除</button>
                    </div>
                  </div>
                </div>
                <div class="cache-current-status">正在读取当前设置可用的收藏快照…</div>
                <input class="cache-file" type="file" accept="application/json,.json" hidden>
                <input class="snapshot-file" type="file" accept="application/json,.json" hidden>
                <div class="cache-import-confirm">
                  <div class="cache-import-copy">
                    <strong>准备导入匹配缓存</strong>
                    <span class="cache-import-filename"></span>
                    <span class="cache-import-text"></span>
                  </div>
                  <div class="button-row cache-import-actions">
                    <button class="button subtle cancel-cache-import" type="button">取消</button>
                    <button class="button subtle cache-confirm confirm-cache-import" type="button">合并导入</button>
                  </div>
                </div>
                <div class="snapshot-import-confirm">
                  <div class="cache-import-copy">
                    <strong>准备导入收藏快照</strong>
                    <span class="snapshot-import-filename cache-import-filename"></span>
                    <span class="snapshot-import-text cache-import-text"></span>
                  </div>
                  <div class="button-row cache-import-actions">
                    <button class="button subtle cancel-snapshot-import" type="button">取消</button>
                    <button class="button subtle cache-confirm confirm-snapshot-import" type="button">合并导入</button>
                  </div>
                </div>
              </section>
              <div class="toolbar">
                <div class="button-row toolbar-actions">
                  <button class="button primary preview" type="button">生成 dry-run 预览</button>
                  <button class="button subtle cancel-scan" type="button" disabled>停止扫描</button>
                  <button class="button subtle export" type="button" disabled>导出预览 JSON</button>
                </div>
                <div class="progress-wrap">
                  <div class="progress-line"></div>
                  <div class="progress-text">准备中…</div>
                </div>
              </div>
              <div class="preview-origin"></div>
              <section class="summary" aria-label="预览汇总">
                <div class="stat"><strong data-stat="add">0</strong><span>新增</span></div>
                <div class="stat"><strong data-stat="update">0</strong><span>资料更新</span></div>
                <div class="stat"><strong data-stat="conflict">0</strong><span>状态冲突</span></div>
                <div class="stat"><strong data-stat="review">0</strong><span>待确认</span></div>
                <div class="stat"><strong data-stat="unmatched">0</strong><span>未匹配</span></div>
                <div class="stat"><strong data-stat="noop">0</strong><span>无需操作</span></div>
              </section>
              <div class="filters">
                ${[
                  ['all', '全部'],
                  ['selected', '已勾选'],
                  ['add', '新增'],
                  ['update', '资料更新'],
                  ['conflict', '冲突'],
                  ['review', '待确认'],
                  ['unmatched', '未匹配'],
                  ['noop', '无需操作'],
                ].map(([key, label]) => `<button class="filter${key === 'all' ? ' active' : ''}" data-filter="${key}" type="button">${label}</button>`).join('')}
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th><input class="select-all" type="checkbox" aria-label="全选当前页可执行项目"></th>
                      <th>方向</th>
                      <th>源条目</th>
                      <th>目标匹配</th>
                      <th>结果</th>
                      <th>置信度</th>
                    </tr>
                  </thead>
                  <tbody></tbody>
                </table>
              </div>
              <nav class="pagination" aria-label="预览结果分页">
                <button class="button subtle page-prev" type="button">上一页</button>
                <span class="page-status" aria-live="polite">第 1 / 1 页</span>
                <button class="button subtle page-next" type="button">下一页</button>
              </nav>
              <div class="confirm">
                <div>
                  <strong>即将修改真实收藏</strong>
                  <span class="confirm-text"></span>
                </div>
                <div class="button-row">
                  <button class="button subtle abort-confirm" type="button">返回预览</button>
                  <button class="button danger confirm-run" type="button">确认并开始慢速执行</button>
                </div>
              </div>
              <pre class="log" aria-live="polite"></pre>
            </div>
            <footer class="footer">
              <span class="footer-note">预览本身只发送读取与搜索请求，不会修改账号。</span>
              <div class="button-row footer-actions">
                <button class="button subtle pause" type="button" disabled>暂停</button>
                <button class="button subtle stop" type="button" disabled>停止</button>
                <button class="button danger execute" type="button" disabled>执行已勾选项</button>
              </div>
            </footer>
          </section>
        </div>
      `;
    }

    collectElements() {
      const query = (selector) => this.shadow.querySelector(selector);
      this.elements = {
        launcher: query('.launcher'),
        overlay: query('.overlay'),
        close: query('.close'),
        doubanProfile: query('[name="doubanProfile"]'),
        bangumiProfile: query('[name="bangumiProfile"]'),
        direction: query('[name="direction"]'),
        media: query('[name="media"]'),
        previewMode: query('[name="previewMode"]'),
        delay: query('[name="writeDelaySeconds"]'),
        statuses: Array.from(this.shadow.querySelectorAll('[name="status"]')),
        overwriteMetadata: query('[name="overwriteMetadata"]'),
        preview: query('.preview'),
        cancelScan: query('.cancel-scan'),
        clearCache: query('.clear-cache'),
        clearSnapshots: query('.clear-snapshots'),
        exportCache: query('.export-cache'),
        importCache: query('.import-cache'),
        cacheFile: query('.cache-file'),
        exportSnapshots: query('.export-snapshots'),
        importSnapshots: query('.import-snapshots'),
        snapshotFile: query('.snapshot-file'),
        cacheStatus: query('.cache-status'),
        cacheMatchCount: query('.cache-match-count'),
        cacheSnapshotCount: query('.cache-snapshot-count'),
        cacheCurrentStatus: query('.cache-current-status'),
        cacheImportConfirm: query('.cache-import-confirm'),
        cacheImportFilename: query('.cache-import-filename'),
        cacheImportText: query('.cache-import-text'),
        cancelCacheImport: query('.cancel-cache-import'),
        confirmCacheImport: query('.confirm-cache-import'),
        snapshotImportConfirm: query('.snapshot-import-confirm'),
        snapshotImportFilename: query('.snapshot-import-filename'),
        snapshotImportText: query('.snapshot-import-text'),
        cancelSnapshotImport: query('.cancel-snapshot-import'),
        confirmSnapshotImport: query('.confirm-snapshot-import'),
        exportButton: query('.export'),
        progressWrap: query('.progress-wrap'),
        progressText: query('.progress-text'),
        previewOrigin: query('.preview-origin'),
        summary: query('.summary'),
        filters: query('.filters'),
        filterButtons: Array.from(this.shadow.querySelectorAll('.filter')),
        tableWrap: query('.table-wrap'),
        tableBody: query('tbody'),
        selectAll: query('.select-all'),
        pagination: query('.pagination'),
        pageStatus: query('.page-status'),
        pagePrev: query('.page-prev'),
        pageNext: query('.page-next'),
        confirm: query('.confirm'),
        confirmText: query('.confirm-text'),
        abortConfirm: query('.abort-confirm'),
        confirmRun: query('.confirm-run'),
        log: query('.log'),
        footerNote: query('.footer-note'),
        execute: query('.execute'),
        pause: query('.pause'),
        stop: query('.stop'),
      };
    }

    enhanceSelects() {
      [
        this.elements.direction,
        this.elements.media,
        this.elements.previewMode,
      ].forEach((select) => this.enhanceSelect(select));

      this.shadow.addEventListener('click', (event) => {
        if (!event.target?.closest?.('.custom-select')) this.closeCustomSelects();
      });
    }

    enhanceSelect(select) {
      if (!select || select.closest('.custom-select')) return;
      const wrapper = document.createElement('div');
      const trigger = document.createElement('button');
      const value = document.createElement('span');
      const menu = document.createElement('div');
      const label = this.shadow.querySelector(`label[for="${select.id}"]`);
      const triggerId = `${select.id}-trigger`;
      const valueId = `${select.id}-value`;
      const menuId = `${select.id}-menu`;

      wrapper.className = 'custom-select';
      trigger.className = 'select-trigger';
      trigger.type = 'button';
      trigger.id = triggerId;
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-controls', menuId);
      value.className = 'select-value';
      value.id = valueId;
      trigger.append(value);
      trigger.insertAdjacentHTML('beforeend', `
        <svg class="select-chevron" viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3.5 6 4.5 4 4.5-4"></path>
        </svg>
      `);

      menu.className = 'select-menu';
      menu.id = menuId;
      menu.hidden = true;
      menu.setAttribute('role', 'listbox');
      Array.from(select.options).forEach((option, index) => {
        const item = document.createElement('button');
        item.className = 'select-option';
        item.type = 'button';
        item.id = `${menuId}-option-${index}`;
        item.dataset.value = option.value;
        item.textContent = option.textContent;
        item.disabled = option.disabled;
        item.hidden = option.hidden;
        item.tabIndex = -1;
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', 'false');
        item.addEventListener('click', () => this.chooseCustomSelectOption(select, option.value));
        item.addEventListener('keydown', (event) => this.handleCustomSelectOptionKeydown(event, select));
        menu.append(item);
      });

      select.before(wrapper);
      select.classList.add('native-select');
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');
      wrapper.append(select, trigger, menu);

      if (label) {
        if (!label.id) label.id = `${select.id}-label`;
        label.htmlFor = triggerId;
        trigger.setAttribute('aria-labelledby', `${label.id} ${valueId}`);
        menu.setAttribute('aria-labelledby', label.id);
      } else {
        trigger.setAttribute('aria-labelledby', valueId);
      }

      this.customSelects.set(select, {
        select,
        wrapper,
        trigger,
        value,
        menu,
        options: Array.from(menu.querySelectorAll('.select-option')),
      });
      trigger.addEventListener('click', () => this.toggleCustomSelect(select));
      trigger.addEventListener('keydown', (event) => this.handleCustomSelectTriggerKeydown(event, select));
      select.addEventListener('change', () => this.syncCustomSelect(select));
      this.syncCustomSelect(select);
    }

    syncCustomSelect(select) {
      const control = this.customSelects.get(select);
      if (!control) return;
      const selectedOption = Array.from(select.options).find((option) => option.value === select.value);
      control.value.textContent = selectedOption?.textContent || '';
      control.trigger.disabled = select.disabled;
      control.trigger.setAttribute('aria-disabled', String(select.disabled));
      control.options.forEach((item) => {
        const selected = item.dataset.value === select.value;
        item.setAttribute('aria-selected', String(selected));
      });
      if (select.disabled) this.closeCustomSelect(select);
    }

    syncCustomSelects() {
      this.customSelects.forEach((control, select) => this.syncCustomSelect(select));
    }

    toggleCustomSelect(select) {
      const control = this.customSelects.get(select);
      if (!control || select.disabled) return;
      if (control.wrapper.classList.contains('open')) {
        this.closeCustomSelect(select);
      } else {
        this.openCustomSelect(select);
      }
    }

    openCustomSelect(select) {
      const control = this.customSelects.get(select);
      if (!control || select.disabled) return;
      this.closeCustomSelects(select);
      this.syncCustomSelect(select);
      control.wrapper.classList.add('open');
      control.menu.hidden = false;
      control.trigger.setAttribute('aria-expanded', 'true');
      const selected = control.options.find((item) => item.dataset.value === select.value)
        || control.options.find((item) => !item.disabled && !item.hidden);
      requestAnimationFrame(() => selected?.focus({ preventScroll: true }));
    }

    closeCustomSelect(select, restoreFocus = false) {
      const control = this.customSelects.get(select);
      if (!control) return;
      control.wrapper.classList.remove('open');
      control.menu.hidden = true;
      control.trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) control.trigger.focus({ preventScroll: true });
    }

    closeCustomSelects(exceptSelect = null) {
      this.customSelects.forEach((control, select) => {
        if (select !== exceptSelect) this.closeCustomSelect(select);
      });
    }

    chooseCustomSelectOption(select, nextValue) {
      if (select.disabled) return;
      const changed = select.value !== nextValue;
      select.value = nextValue;
      this.syncCustomSelect(select);
      this.closeCustomSelect(select, true);
      if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
    }

    moveCustomSelectFocus(select, offset) {
      const control = this.customSelects.get(select);
      if (!control) return;
      const available = control.options.filter((item) => !item.disabled && !item.hidden);
      if (!available.length) return;
      const currentIndex = available.indexOf(this.shadow.activeElement);
      const selectedIndex = available.findIndex((item) => item.dataset.value === select.value);
      const startIndex = currentIndex >= 0 ? currentIndex : Math.max(0, selectedIndex);
      const nextIndex = Math.min(available.length - 1, Math.max(0, startIndex + offset));
      available[nextIndex].focus({ preventScroll: true });
    }

    handleCustomSelectTriggerKeydown(event, select) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        this.openCustomSelect(select);
        return;
      }
      if (
        event.key === 'Escape'
        && this.customSelects.get(select)?.wrapper.classList.contains('open')
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.closeCustomSelect(select);
      }
    }

    handleCustomSelectOptionKeydown(event, select) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        this.moveCustomSelectFocus(select, event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        event.stopPropagation();
        const control = this.customSelects.get(select);
        const available = control?.options.filter((item) => !item.disabled && !item.hidden) || [];
        available[event.key === 'Home' ? 0 : available.length - 1]?.focus({ preventScroll: true });
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        event.stopPropagation();
        this.chooseCustomSelectOption(select, event.currentTarget.dataset.value);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeCustomSelect(select, true);
        return;
      }
      if (event.key === 'Tab') this.closeCustomSelect(select);
    }

    bindEvents() {
      const e = this.elements;
      e.launcher.addEventListener('click', () => this.open());
      e.close.addEventListener('click', () => this.close());
      e.overlay.addEventListener('click', (event) => {
        if (event.target === e.overlay && !this.executing) this.close();
      });
      this.shadow.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !this.executing) this.close();
      });
      [
        e.doubanProfile,
        e.bangumiProfile,
        e.direction,
        e.media,
        e.previewMode,
        e.overwriteMetadata,
      ]
        .forEach((element) => element.addEventListener('change', () => {
          this.readConfig();
          this.invalidatePlan('同步设置已更改，请重新生成 dry-run 预览。');
        }));
      e.statuses.forEach((element) => element.addEventListener('change', () => {
        this.readConfig();
        this.invalidatePlan('同步状态已更改，请重新生成 dry-run 预览。');
      }));
      e.delay.addEventListener('change', () => this.readConfig());
      e.preview.addEventListener('click', () => this.generatePreview());
      e.cancelScan.addEventListener('click', () => this.controller?.cancel());
      e.clearCache.addEventListener('click', () => {
        deleteStorageValue(STORAGE_MATCH_CACHE);
        this.pendingCacheImport = null;
        e.cacheImportConfirm.classList.remove('visible');
        this.renderCacheStatus();
        this.log('已清除匹配缓存。');
      });
      e.clearSnapshots.addEventListener('click', () => {
        deleteStorageValue(STORAGE_COLLECTION_SNAPSHOTS);
        this.pendingSnapshotImport = null;
        e.snapshotImportConfirm.classList.remove('visible');
        this.invalidatePlan('已清除收藏快照；请重新生成 dry-run 预览。');
        this.renderCacheStatus();
        this.log('已清除全部收藏快照。');
      });
      e.exportCache.addEventListener('click', () => this.exportMatchCache());
      e.importCache.addEventListener('click', () => {
        e.cacheFile.value = '';
        e.cacheFile.click();
      });
      e.cacheFile.addEventListener('change', () => this.prepareMatchCacheImport());
      e.cancelCacheImport.addEventListener('click', () => this.cancelMatchCacheImport());
      e.confirmCacheImport.addEventListener('click', () => this.applyMatchCacheImport());
      e.exportSnapshots.addEventListener('click', () => this.exportCollectionSnapshots());
      e.importSnapshots.addEventListener('click', () => {
        e.snapshotFile.value = '';
        e.snapshotFile.click();
      });
      e.snapshotFile.addEventListener('change', () => this.prepareCollectionSnapshotImport());
      e.cancelSnapshotImport.addEventListener('click', () => this.cancelCollectionSnapshotImport());
      e.confirmSnapshotImport.addEventListener('click', () => this.applyCollectionSnapshotImport());
      e.exportButton.addEventListener('click', () => this.exportPlan());
      e.filterButtons.forEach((button) => button.addEventListener('click', () => {
        this.filter = button.dataset.filter;
        this.page = 1;
        e.filterButtons.forEach((candidate) => candidate.classList.toggle('active', candidate === button));
        this.renderRows();
      }));
      e.pagePrev.addEventListener('click', () => {
        this.page -= 1;
        this.renderRows();
      });
      e.pageNext.addEventListener('click', () => {
        this.page += 1;
        this.renderRows();
      });
      e.tableBody.addEventListener('change', (event) => this.handleTableChange(event));
      e.tableBody.addEventListener('click', (event) => this.handleTableClick(event));
      e.selectAll.addEventListener('change', () => {
        this.currentPage().rows.forEach((row) => {
          if (this.isActionable(row)) row.selected = e.selectAll.checked;
        });
        e.tableBody.querySelectorAll('input[data-action="select"]').forEach((checkbox) => {
          if (!checkbox.disabled) checkbox.checked = e.selectAll.checked;
        });
        if (this.filter === 'selected' && !e.selectAll.checked) this.renderRows();
        else this.renderSelectionState();
      });
      e.execute.addEventListener('click', () => this.showExecutionConfirmation());
      e.abortConfirm.addEventListener('click', () => e.confirm.classList.remove('visible'));
      e.confirmRun.addEventListener('click', () => this.executePlan());
      e.pause.addEventListener('click', () => this.togglePause());
      e.stop.addEventListener('click', () => this.controller?.cancel());
    }

    renderConfig() {
      const e = this.elements;
      e.doubanProfile.value = this.config.doubanProfile || '';
      e.bangumiProfile.value = this.config.bangumiProfile || '';
      e.direction.value = this.config.direction;
      e.media.value = this.config.media;
      e.previewMode.value = this.config.previewMode;
      e.delay.value = this.config.writeDelaySeconds;
      e.overwriteMetadata.checked = Boolean(this.config.overwriteMetadata);
      e.statuses.forEach((checkbox) => {
        checkbox.checked = this.config.statuses.includes(checkbox.value);
      });
      this.syncCustomSelects();
      this.renderCacheStatus();
    }

    renderCacheStatus() {
      const e = this.elements;
      if (!e.cacheMatchCount || !e.cacheSnapshotCount || !e.cacheCurrentStatus) return;
      const matchCount = storedObjectEntryCount(STORAGE_MATCH_CACHE);
      const snapshots = listCollectionSnapshots();
      const snapshotCount = snapshots.length;
      e.cacheMatchCount.textContent = `${matchCount} 条`;
      e.cacheSnapshotCount.textContent = `${snapshotCount} 份`;
      const details = [];
      const doubanUserId = parseDoubanUserId(this.config.doubanProfile);
      const bangumi = parseBangumiProfile(this.config.bangumiProfile);
      if (doubanUserId && bangumi.userId && MEDIA_META[this.config.media]) {
        const scopes = makePreviewCollectionScopes(this.config, {
          doubanUserId,
          bangumiUserId: bangumi.userId,
          bangumiHost: bangumi.host,
        });
        [
          ['豆瓣', findCollectionSnapshot(scopes.douban, snapshots)],
          ['Bangumi', findCollectionSnapshot(scopes.bangumi, snapshots)],
        ].forEach(([label, snapshot]) => {
          if (snapshot) {
            details.push(
              `${label} ${snapshot.itemCount} 项 · ${this.formatCacheAge(snapshot.savedAt)}`,
            );
          } else {
            details.push(`${label}暂无适用快照`);
          }
        });
      }
      e.cacheCurrentStatus.textContent = details.length
        ? `当前设置可用：${details.join(' ｜ ')}`
        : '填写两站主页并选择收藏类型后，将显示当前设置可用的快照。';
      e.exportCache.disabled = !matchCount || this.executing || Boolean(this.controller);
      e.exportSnapshots.disabled = !snapshotCount || this.executing || Boolean(this.controller);
    }

    formatCacheAge(timestamp) {
      const elapsed = Math.max(0, Date.now() - Number(timestamp || 0));
      if (elapsed < 60 * 1000) return '刚刚';
      if (elapsed < 60 * 60 * 1000) return `${Math.floor(elapsed / (60 * 1000))} 分钟前`;
      if (elapsed < 24 * 60 * 60 * 1000) return `${Math.floor(elapsed / (60 * 60 * 1000))} 小时前`;
      return `${Math.floor(elapsed / (24 * 60 * 60 * 1000))} 天前`;
    }

    readConfig() {
      const e = this.elements;
      const statuses = e.statuses.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value);
      this.config = {
        ...this.config,
        doubanProfile: compactText(e.doubanProfile.value),
        bangumiProfile: compactText(e.bangumiProfile.value),
        direction: e.direction.value,
        media: e.media.value,
        previewMode: e.previewMode.value,
        writeDelaySeconds: clamp(Number(e.delay.value) || 3, 2, 30),
        overwriteMetadata: e.overwriteMetadata.checked,
        statuses,
      };
      this.renderConfig();
      this.saveConfig();
      return this.config;
    }

    invalidatePlan(message = '') {
      this.previewFingerprint = '';
      this.previewVerified = false;
      this.previewSnapshotRefs = [];
      this.previewReferencesCurrent = false;
      this.previewOriginText = '';
      this.page = 1;
      if (!this.plan.length) {
        this.renderPlan();
        return;
      }
      this.plan = [];
      this.elements.confirm.classList.remove('visible');
      this.renderPlan();
      if (message) this.log(message);
    }

    open() {
      this.elements.overlay.classList.add('open');
      this.elements.close.focus();
    }

    close() {
      if (this.executing) return;
      this.closeCustomSelects();
      this.elements.overlay.classList.remove('open');
      this.elements.confirm.classList.remove('visible');
    }

    setBusy(busy, message = '') {
      const e = this.elements;
      e.progressWrap.classList.toggle('visible', busy);
      e.progressText.textContent = message;
      e.preview.disabled = busy || this.executing;
      e.cancelScan.disabled = !busy || this.executing;
      e.clearCache.disabled = busy || this.executing;
      e.clearSnapshots.disabled = busy || this.executing;
      e.importCache.disabled = busy || this.executing;
      e.exportCache.disabled = busy
        || this.executing
        || !storedObjectEntryCount(STORAGE_MATCH_CACHE);
      e.importSnapshots.disabled = busy || this.executing;
      e.exportSnapshots.disabled = busy
        || this.executing
        || !storedObjectEntryCount(STORAGE_COLLECTION_SNAPSHOTS);
      [
        e.cancelCacheImport,
        e.confirmCacheImport,
        e.cancelSnapshotImport,
        e.confirmSnapshotImport,
      ].forEach((button) => {
        button.disabled = busy || this.executing;
      });
      e.previewMode.disabled = busy || this.executing;
      this.syncCustomSelect(e.previewMode);
    }

    progress(message) {
      this.elements.progressText.textContent = message;
    }

    log(message, level = 'info') {
      const time = new Date().toLocaleTimeString();
      const prefix = level === 'error' ? '✕' : level === 'success' ? '✓' : '•';
      this.elements.log.classList.add('visible');
      this.elements.log.textContent += `${time} ${prefix} ${message}\n`;
      this.elements.log.scrollTop = this.elements.log.scrollHeight;
    }

    validateConfig(config) {
      const doubanUserId = parseDoubanUserId(config.doubanProfile);
      const bangumi = parseBangumiProfile(config.bangumiProfile);
      if (!doubanUserId) throw new Error('请输入有效的豆瓣主页 URL 或用户 ID');
      if (!bangumi.userId) throw new Error('请输入有效的 Bangumi 主页 URL 或用户 ID');
      if (!['douban-bangumi', 'bangumi-douban', 'two-way'].includes(config.direction)) {
        throw new Error('请选择有效的同步方向');
      }
      if (!MEDIA_META[config.media]) throw new Error('请选择有效的收藏类型');
      if (!config.statuses.length) throw new Error('请至少选择一种同步状态');
      if (!['full', 'quick', 'snapshot'].includes(config.previewMode)) {
        throw new Error('请选择有效的预览数据来源');
      }
      return { doubanUserId, bangumiUserId: bangumi.userId, bangumiHost: bangumi.host };
    }

    downloadJson(payload, filename) {
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    exportMatchCache() {
      const cache = readMatchCache();
      const count = Object.keys(cache).length;
      if (!count) {
        this.log('当前没有可导出的匹配缓存。');
        return;
      }
      const payload = createMatchCacheExport(cache);
      this.downloadJson(
        payload,
        `douban-bangumi-match-cache-${new Date().toISOString().slice(0, 10)}.json`,
      );
      this.log(`已导出 ${count} 条匹配缓存；文件不包含登录凭据。`, 'success');
    }

    async prepareMatchCacheImport() {
      const file = this.elements.cacheFile.files?.[0];
      if (!file) return;
      this.pendingCacheImport = null;
      this.pendingSnapshotImport = null;
      this.elements.cacheImportConfirm.classList.remove('visible');
      this.elements.snapshotImportConfirm.classList.remove('visible');
      try {
        if (file.size > MAX_MATCH_CACHE_IMPORT_BYTES) {
          throw new Error(`缓存文件过大（最多 ${Math.round(MAX_MATCH_CACHE_IMPORT_BYTES / 1024 / 1024)} MB）`);
        }
        const text = await file.text();
        const parsed = parseMatchCacheExport(JSON.parse(text));
        if (!parsed.valid) throw new Error('缓存文件中没有有效的匹配条目');
        const preview = mergeMatchCaches(readMatchCache(), parsed.cache);
        this.pendingCacheImport = {
          filename: limitedText(file.name, 180),
          cache: parsed.cache,
          invalid: parsed.invalid,
          duplicates: parsed.duplicates,
        };
        const stats = preview.stats;
        this.elements.cacheImportFilename.textContent = this.pendingCacheImport.filename;
        this.elements.cacheImportText.textContent = (
          `新增 ${stats.added}、更新 ${stats.updated}、`
          + `跳过较新或相同条目 ${stats.skipped}`
          + `${parsed.invalid ? `，无效 ${parsed.invalid}` : ''}`
          + `${parsed.duplicates ? `，重复 ${parsed.duplicates}` : ''}。尚未写入缓存。`
        );
        this.elements.cacheImportConfirm.classList.add('visible');
        this.log('匹配缓存文件已校验，请确认合并结果。');
      } catch (error) {
        this.log(`无法导入匹配缓存：${error.message || String(error)}`, 'error');
      } finally {
        this.elements.cacheFile.value = '';
      }
    }

    cancelMatchCacheImport() {
      this.pendingCacheImport = null;
      this.elements.cacheImportConfirm.classList.remove('visible');
      this.elements.cacheImportFilename.textContent = '';
      this.elements.cacheImportText.textContent = '';
      this.log('已取消导入匹配缓存。');
    }

    applyMatchCacheImport() {
      if (!this.pendingCacheImport) return;
      const { cache, invalid } = this.pendingCacheImport;
      const result = mergeMatchCaches(readMatchCache(), cache);
      const persisted = writeMatchCache(result.cache);
      this.pendingCacheImport = null;
      this.elements.cacheImportConfirm.classList.remove('visible');
      this.elements.cacheImportFilename.textContent = '';
      this.elements.cacheImportText.textContent = '';
      this.invalidatePlan();
      this.renderCacheStatus();
      this.log(
        `匹配缓存已合并：新增 ${result.stats.added}、更新 ${result.stats.updated}、`
        + `跳过 ${result.stats.skipped}${invalid ? `、无效 ${invalid}` : ''}；`
        + `当前共 ${Object.keys(persisted).length} 条。`,
        'success',
      );
    }

    exportCollectionSnapshots() {
      const payload = createCollectionSnapshotExport(readCollectionSnapshotStore());
      if (!payload.snapshots.length) {
        this.log('当前没有可导出的收藏快照。');
        return;
      }
      this.downloadJson(
        payload,
        `douban-bangumi-collection-snapshots-${new Date().toISOString().slice(0, 10)}.json`,
      );
      this.log(
        `已导出 ${payload.snapshots.length} 份收藏快照；文件可能包含评分、标签和短评，请妥善保存。`,
        'success',
      );
    }

    async prepareCollectionSnapshotImport() {
      const file = this.elements.snapshotFile.files?.[0];
      if (!file) return;
      this.pendingSnapshotImport = null;
      this.pendingCacheImport = null;
      this.elements.snapshotImportConfirm.classList.remove('visible');
      this.elements.cacheImportConfirm.classList.remove('visible');
      try {
        if (file.size > MAX_SNAPSHOT_IMPORT_BYTES) {
          throw new Error(`快照文件过大（最多 ${Math.round(MAX_SNAPSHOT_IMPORT_BYTES / 1024 / 1024)} MB）`);
        }
        const text = await file.text();
        const parsed = parseCollectionSnapshotExport(JSON.parse(text));
        if (!parsed.valid) throw new Error('快照文件中没有有效的收藏快照');
        const preview = mergeCollectionSnapshotStores(
          readCollectionSnapshotStore(),
          parsed.store,
        );
        this.pendingSnapshotImport = {
          filename: limitedText(file.name, 180),
          store: parsed.store,
          invalid: parsed.invalid,
          duplicates: parsed.duplicates,
        };
        const stats = preview.stats;
        this.elements.snapshotImportFilename.textContent = this.pendingSnapshotImport.filename;
        this.elements.snapshotImportText.textContent = (
          `新增 ${stats.added}、更新 ${stats.updated}、`
          + `跳过较新或相同快照 ${stats.skipped}`
          + `${parsed.invalid ? `，无效 ${parsed.invalid}` : ''}`
          + `${parsed.duplicates ? `，重复 ${parsed.duplicates}` : ''}。尚未写入缓存。`
        );
        this.elements.snapshotImportConfirm.classList.add('visible');
        this.log('收藏快照文件已校验，请确认合并结果。');
      } catch (error) {
        this.log(`无法导入收藏快照：${error.message || String(error)}`, 'error');
      } finally {
        this.elements.snapshotFile.value = '';
      }
    }

    cancelCollectionSnapshotImport() {
      this.pendingSnapshotImport = null;
      this.elements.snapshotImportConfirm.classList.remove('visible');
      this.elements.snapshotImportFilename.textContent = '';
      this.elements.snapshotImportText.textContent = '';
      this.log('已取消导入收藏快照。');
    }

    applyCollectionSnapshotImport() {
      if (!this.pendingSnapshotImport) return;
      const { store, invalid } = this.pendingSnapshotImport;
      const result = mergeCollectionSnapshotStores(readCollectionSnapshotStore(), store);
      const persisted = writeCollectionSnapshotStore(result.store);
      this.pendingSnapshotImport = null;
      this.elements.snapshotImportConfirm.classList.remove('visible');
      this.elements.snapshotImportFilename.textContent = '';
      this.elements.snapshotImportText.textContent = '';
      this.invalidatePlan();
      this.renderCacheStatus();
      this.log(
        `收藏快照已合并：新增 ${result.stats.added}、更新 ${result.stats.updated}、`
        + `跳过 ${result.stats.skipped}${invalid ? `、无效 ${invalid}` : ''}；`
        + `当前共 ${Object.keys(persisted).length} 份。`,
        'success',
      );
    }

    async loadCollectionSnapshotForPreview(scope, mode, context, cached = null) {
      const siteLabel = scope.site === 'douban' ? '豆瓣' : 'Bangumi';
      if (mode === 'snapshot') {
        if (!cached) {
          throw new Error(`${siteLabel} 没有适用于当前账号、类型和状态的收藏快照`);
        }
        return {
          snapshot: cached,
          description: `${siteLabel}直接使用 ${this.formatCacheAge(cached.savedAt)}的快照`,
        };
      }
      if (mode === 'full') {
        this.log(`${siteLabel}开始完整扫描并刷新快照。`);
        return {
          snapshot: await fetchCollectionScope(scope, context),
          description: `${siteLabel}完整扫描`,
        };
      }
      if (!cached) {
        this.log(`${siteLabel}没有适用快照，将进行一次完整扫描。`);
        return {
          snapshot: await fetchCollectionScope(scope, context),
          description: `${siteLabel}首次完整扫描`,
        };
      }

      const verification = await verifyCollectionSnapshot(cached, scope, context);
      if (verification.unchanged) {
        this.log(`${siteLabel}快速校验通过，复用 ${this.formatCacheAge(cached.savedAt)}的快照。`, 'success');
        return {
          snapshot: cached,
          description: `${siteLabel}快速校验通过并复用快照`,
        };
      }
      this.log(`${siteLabel}${verification.reason}，仅重新扫描该站点。`);
      return {
        snapshot: await fetchCollectionScope(scope, context),
        description: `${siteLabel}发现变化并刷新快照`,
      };
    }

    async generatePreview() {
      if (this.executing) return;
      const config = this.readConfig();
      let profiles;
      try {
        profiles = this.validateConfig(config);
      } catch (error) {
        this.log(error.message, 'error');
        this.open();
        return;
      }

      this.plan = [];
      this.page = 1;
      this.previewFingerprint = '';
      this.previewVerified = false;
      this.previewSnapshotRefs = [];
      this.previewReferencesCurrent = false;
      this.previewOriginText = '';
      this.renderPlan();
      this.elements.log.textContent = '';
      this.elements.log.classList.remove('visible');
      this.controller = new TaskController();
      this.setBusy(true, '准备生成预览…');
      this.log('开始 dry-run：此阶段不会写入收藏。');

      let requestCount = 0;
      const client = new PoliteHttpClient({
        gapMs: clamp(Number(config.readGapMs) || 1200, 900, 5000),
        onRequest: ({ method, url }) => {
          requestCount += 1;
          console.debug(SCRIPT_TAG, method, requestUrlForLog(url));
        },
      });

      try {
        const context = {
          client,
          controller: this.controller,
          onProgress: (message) => this.progress(message),
        };
        const scopes = makePreviewCollectionScopes(config, profiles);
        const mode = config.previewMode;
        const availableSnapshots = listCollectionSnapshots();
        const existingSnapshots = {
          douban: findCollectionSnapshot(scopes.douban, availableSnapshots),
          bangumi: findCollectionSnapshot(scopes.bangumi, availableSnapshots),
        };
        if (mode === 'snapshot' && (!existingSnapshots.douban || !existingSnapshots.bangumi)) {
          throw new Error('零请求模式需要两站都有适用快照；请先选择“快速校验”或“完整扫描”');
        }
        const doubanResult = await this.loadCollectionSnapshotForPreview(
          scopes.douban,
          mode,
          context,
          existingSnapshots.douban,
        );
        const bangumiResult = await this.loadCollectionSnapshotForPreview(
          scopes.bangumi,
          mode,
          context,
          existingSnapshots.bangumi,
        );
        touchCollectionSnapshots([doubanResult.snapshot, bangumiResult.snapshot]);
        const doubanItems = collectionItemsFromSnapshot(doubanResult.snapshot, scopes.douban);
        const bangumiItems = collectionItemsFromSnapshot(bangumiResult.snapshot, scopes.bangumi);
        this.log(`收藏数据就绪：豆瓣 ${doubanItems.length} 项，Bangumi ${bangumiItems.length} 项。`);
        const doubanSourceItems = doubanItems.filter((item) => config.statuses.includes(item.status));
        const bangumiSourceItems = bangumiItems.filter((item) => config.statuses.includes(item.status));

        const cache = readMatchCache();
        const planArgs = {
          mediaKey: config.media,
          bangumiHost: profiles.bangumiHost,
          overwriteMetadata: config.overwriteMetadata,
          client,
          controller: this.controller,
          onProgress: (message) => this.progress(message),
          cache,
          allowSearch: mode !== 'snapshot',
        };
        if (config.direction === 'douban-bangumi') {
          this.plan = await buildOneWayPlan({
            ...planArgs,
            sourceItems: doubanSourceItems,
            targetItems: bangumiItems,
            sourceSite: 'douban',
          });
        } else if (config.direction === 'bangumi-douban') {
          this.plan = await buildOneWayPlan({
            ...planArgs,
            sourceItems: bangumiSourceItems,
            targetItems: doubanItems,
            sourceSite: 'bangumi',
          });
        } else {
          this.plan = await buildTwoWayPlan({
            ...planArgs,
            doubanItems,
            bangumiItems,
            sourceStatuses: config.statuses,
          });
        }
        this.previewFingerprint = makePreviewFingerprint(config);
        this.previewVerified = mode !== 'snapshot';
        this.previewSnapshotRefs = [
          snapshotReference(doubanResult.snapshot),
          snapshotReference(bangumiResult.snapshot),
        ].filter(Boolean);
        this.previewReferencesCurrent = this.previewSnapshotRefs.length === 2;
        this.previewOriginText = `${doubanResult.description}；${bangumiResult.description}。`;
        if (mode === 'snapshot') {
          this.previewOriginText += ' 未发送网络请求；此预览未经校验，只能检查或导出。';
        } else if (mode === 'quick') {
          this.previewOriginText += ' 快速校验为首屏与分页抽样，不等同于完整扫描。';
        }
        this.log(
          `预览已生成，共 ${this.plan.length} 条对照结果；发送 ${requestCount} 个只读请求。`,
          'success',
        );
      } catch (error) {
        if (this.controller.cancelled) this.log('扫描已停止。');
        else {
          console.error(SCRIPT_TAG, error);
          this.log(error.message || String(error), 'error');
        }
      } finally {
        this.controller = null;
        this.setBusy(false);
        this.renderCacheStatus();
        this.renderPlan();
      }
    }

    isActionable(row) {
      return Boolean(
        !row.locked
        && (row.target?.id || row.existing?.id)
        && ['add', 'update', 'conflict', 'review'].includes(row.action)
        && row.state !== 'success'
      );
    }

    filteredRows() {
      if (this.filter === 'all') return this.plan;
      if (this.filter === 'selected') return this.plan.filter((row) => row.selected);
      return this.plan.filter((row) => row.action === this.filter);
    }

    currentPage() {
      const pagination = paginateRows(this.filteredRows(), this.page);
      this.page = pagination.page;
      return pagination;
    }

    setText(element, value) {
      const text = String(value ?? '');
      if (element && element.textContent !== text) element.textContent = text;
    }

    renderSelectionState() {
      const e = this.elements;
      const executionReady = Boolean(
        this.plan.length
        && this.previewVerified
        && this.previewReferencesCurrent
      );
      let actionableSelected = 0;
      this.plan.forEach((row) => {
        if (row.selected && this.isActionable(row)) actionableSelected += 1;
      });
      e.execute.disabled = !actionableSelected || this.executing || !executionReady;
      this.setText(
        e.execute,
        actionableSelected && !executionReady
          ? `需校验后执行（${actionableSelected}）`
          : actionableSelected
            ? `执行已勾选项（${actionableSelected}）`
            : '执行已勾选项',
      );
      this.updateSelectAllState();
    }

    renderPlan({ refreshRows = true } = {}) {
      const e = this.elements;
      const summary = summarizePlan(this.plan);
      const hasPlan = this.plan.length > 0;
      e.summary.classList.toggle('visible', hasPlan);
      e.filters.classList.toggle('visible', hasPlan);
      e.tableWrap.classList.toggle('visible', hasPlan);
      const referencesCurrent = this.plan.length && this.previewReferencesCurrent;
      const executionReady = this.previewVerified && referencesCurrent;
      e.previewOrigin.classList.toggle('visible', Boolean(hasPlan && this.previewOriginText));
      e.previewOrigin.classList.toggle('unverified', Boolean(hasPlan && !executionReady));
      this.setText(e.previewOrigin, hasPlan ? this.previewOriginText : '');
      Object.entries(summary).forEach(([key, value]) => {
        const element = this.shadow.querySelector(`[data-stat="${key}"]`);
        this.setText(element, value);
      });
      e.exportButton.disabled = !hasPlan || this.executing;
      this.setText(e.footerNote, hasPlan && !executionReady
        ? '当前预览未通过执行校验；请选择快速校验或完整扫描重新生成。'
        : '预览本身只发送读取与搜索请求，不会修改账号。');
      this.renderSelectionState();
      if (refreshRows) this.renderRows();
    }

    renderRows() {
      const pagination = this.currentPage();
      const rows = pagination.rows;
      const body = this.elements.tableBody;
      body.replaceChildren();
      const fragment = document.createDocumentFragment();
      rows.forEach((row) => fragment.appendChild(this.makeRow(row)));
      body.appendChild(fragment);
      this.elements.tableWrap.scrollTop = 0;
      this.renderPagination(pagination);
      this.updateSelectAllState(rows);
    }

    renderPagination(pagination = this.currentPage()) {
      const e = this.elements;
      const visible = Boolean(this.plan.length && pagination.totalPages > 1);
      e.pagination.classList.toggle('visible', visible);
      this.setText(
        e.pageStatus,
        `第 ${pagination.page} / ${pagination.totalPages} 页 · 共 ${pagination.totalItems} 条`,
      );
      e.pagePrev.disabled = this.executing || pagination.page <= 1;
      e.pageNext.disabled = this.executing || pagination.page >= pagination.totalPages;
    }

    updateSelectAllState(rows = this.currentPage().rows) {
      const actionable = rows.filter((row) => this.isActionable(row));
      this.elements.selectAll.disabled = this.executing || !actionable.length;
      this.elements.selectAll.checked = Boolean(actionable.length && actionable.every((row) => row.selected));
      this.elements.selectAll.indeterminate = actionable.some((row) => row.selected)
        && !actionable.every((row) => row.selected);
    }

    makeRow(row) {
      const tr = document.createElement('tr');
      tr.dataset.rowId = row.id;
      tr.dataset.state = row.state;

      const selectionCell = document.createElement('td');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.action = 'select';
      checkbox.checked = Boolean(row.selected);
      checkbox.disabled = !this.isActionable(row) || this.executing;
      checkbox.setAttribute('aria-label', `选择 ${row.source.title}`);
      selectionCell.appendChild(checkbox);
      tr.appendChild(selectionCell);

      const directionCell = document.createElement('td');
      directionCell.textContent = directionLabel(row.direction);
      tr.appendChild(directionCell);

      tr.appendChild(this.makeTitleCell(row.source, row.source.status));
      const targetCell = this.makeTitleCell(row.target || row.existing, row.existing?.status);
      if ((!row.target && !row.existing) || row.action === 'review') {
        const manual = document.createElement('div');
        manual.className = 'manual';
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = '目标条目 ID';
        input.dataset.manualInput = row.id;
        input.setAttribute('aria-label', `为 ${row.source.title} 指定目标条目 ID`);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.action = 'manual';
        button.dataset.rowId = row.id;
        button.textContent = '采用';
        manual.append(input, button);
        targetCell.appendChild(manual);
      }
      tr.appendChild(targetCell);

      const resultCell = document.createElement('td');
      const badge = document.createElement('span');
      badge.className = `badge ${row.action}`;
      badge.textContent = row.state === 'success'
        ? '已完成'
        : row.state === 'error'
          ? '失败'
          : actionLabel(row);
      resultCell.appendChild(badge);
      const reason = document.createElement('div');
      reason.className = 'meta';
      reason.textContent = row.error || row.reason;
      resultCell.appendChild(reason);
      tr.appendChild(resultCell);

      const confidenceCell = document.createElement('td');
      confidenceCell.className = 'confidence';
      confidenceCell.textContent = row.confidence ? `${Math.round(row.confidence * 100)}%` : '—';
      tr.appendChild(confidenceCell);
      return tr;
    }

    renderRow(row) {
      const current = Array.from(this.elements.tableBody.children)
        .find((candidate) => candidate.dataset.rowId === row.id);
      if (!current) return false;
      current.replaceWith(this.makeRow(row));
      this.updateSelectAllState();
      return true;
    }

    makeTitleCell(item, status) {
      const cell = document.createElement('td');
      cell.className = 'title-cell';
      if (!item) {
        cell.textContent = '—';
        return cell;
      }
      const link = document.createElement('a');
      link.textContent = item.title || `#${item.id}`;
      if (item.url) {
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      cell.appendChild(link);
      const meta = document.createElement('div');
      meta.className = 'meta';
      const parts = [];
      if (status && STATUS_META[status]) parts.push(STATUS_META[status].short);
      if (item.rating) parts.push(`${item.rating}/${item.site === 'douban' ? 5 : 10}`);
      if (item.id) parts.push(`#${item.id}`);
      meta.textContent = parts.join(' · ');
      cell.appendChild(meta);
      return cell;
    }

    handleTableChange(event) {
      if (this.executing) return;
      if (event.target.dataset.action !== 'select') return;
      const rowId = event.target.closest('tr')?.dataset.rowId;
      const row = this.plan.find((candidate) => candidate.id === rowId);
      if (!row || !this.isActionable(row)) return;
      row.selected = event.target.checked;
      if (this.filter === 'selected' && !row.selected) this.renderRows();
      else this.renderSelectionState();
    }

    handleTableClick(event) {
      if (this.executing) return;
      const button = event.target.closest('button[data-action="manual"]');
      if (!button) return;
      const row = this.plan.find((candidate) => candidate.id === button.dataset.rowId);
      const input = this.shadow.querySelector(`[data-manual-input="${button.dataset.rowId}"]`);
      const id = compactText(input?.value);
      if (!row || !/^\d+$/.test(id)) {
        this.log('手动目标 ID 必须是数字。', 'error');
        return;
      }
      const targetSite = row.direction === 'douban-bangumi' ? 'bangumi' : 'douban';
      const media = MEDIA_META[this.config.media];
      row.target = {
        site: targetSite,
        id,
        title: `手动指定 #${id}`,
        url: targetSite === 'bangumi'
          ? `https://${parseBangumiProfile(this.config.bangumiProfile).host}/subject/${id}`
          : media.doubanType === 'game'
            ? `https://www.douban.com/game/${id}/`
            : `https://${media.doubanHost}/subject/${id}/`,
      };
      row.action = 'review';
      row.reason = '用户手动指定目标条目';
      row.confidence = 1;
      row.locked = false;
      row.selected = true;
      const key = cacheKey(row.source, targetSite, this.config.media);
      const cache = readMatchCache();
      cache[key] = {
        source: sanitizeMatchSource(row.source, parseMatchCacheKey(key)),
        targetSite,
        match: {
          candidate: row.target,
          score: 1,
          gap: 1,
          autoAccept: true,
        },
        savedAt: Date.now(),
      };
      const persisted = writeMatchCache(cache);
      const matchCount = Object.keys(persisted).length;
      this.setText(this.elements.cacheMatchCount, `${matchCount} 条`);
      this.elements.exportCache.disabled = !matchCount || this.executing || Boolean(this.controller);
      this.log(`已将《${row.source.title}》的手动匹配写入匹配缓存。`, 'success');
      if (['all', 'selected', row.action].includes(this.filter)) this.renderRow(row);
      else this.renderRows();
      this.renderPlan({ refreshRows: false });
    }

    showExecutionConfirmation() {
      const config = this.readConfig();
      let profiles;
      try {
        profiles = this.validateConfig(config);
      } catch (error) {
        this.log(error.message, 'error');
        return;
      }
      if (!this.previewFingerprint || this.previewFingerprint !== makePreviewFingerprint(config)) {
        this.invalidatePlan();
        this.log('当前设置与预览不一致，请重新生成 dry-run 预览。', 'error');
        return;
      }
      if (!this.previewVerified) {
        this.log('零请求快照预览不能直接执行；请选择快速校验或完整扫描重新生成预览。', 'error');
        return;
      }
      this.previewReferencesCurrent = snapshotReferencesStillCurrent(this.previewSnapshotRefs);
      if (!this.previewReferencesCurrent) {
        this.invalidatePlan();
        this.log('预览使用的收藏快照已经变化或失效，请重新生成 dry-run 预览。', 'error');
        return;
      }
      const selected = this.plan.filter((row) => row.selected && this.isActionable(row));
      if (!selected.length) return;
      const targetSites = new Set(selected.map((row) => (
        row.direction === 'douban-bangumi' ? 'bangumi' : 'douban'
      )));
      if (
        config.media === 'game'
        && targetSites.has('douban')
        && !/(?:^|\.)douban\.com$/i.test(location.hostname)
      ) {
        this.log('同步到豆瓣游戏时，请从已登录的豆瓣页面打开本助手并重新执行。', 'error');
        return;
      }
      const targets = [];
      if (targetSites.has('douban')) targets.push(`豆瓣 ${profiles.doubanUserId}`);
      if (targetSites.has('bangumi')) targets.push(`Bangumi ${profiles.bangumiUserId}`);
      this.elements.confirmText.textContent = (
        `共 ${selected.length} 项，将写入浏览器当前登录的 ${targets.join('、')}；`
        + `开始前会核对账号，每项间隔约 ${config.writeDelaySeconds} 秒。`
      );
      this.elements.confirm.classList.add('visible');
      this.elements.confirmRun.focus();
    }

    async executePlan() {
      if (this.executing) return;
      const config = this.readConfig();
      let profiles;
      try {
        profiles = this.validateConfig(config);
      } catch (error) {
        this.log(error.message, 'error');
        return;
      }
      if (!this.previewFingerprint || this.previewFingerprint !== makePreviewFingerprint(config)) {
        this.invalidatePlan();
        this.log('当前设置与预览不一致，请重新生成 dry-run 预览。', 'error');
        return;
      }
      if (!this.previewVerified) {
        this.log('零请求快照预览不能直接执行；请先重新生成经过校验的预览。', 'error');
        return;
      }
      this.previewReferencesCurrent = snapshotReferencesStillCurrent(this.previewSnapshotRefs);
      if (!this.previewReferencesCurrent) {
        this.invalidatePlan();
        this.log('预览使用的收藏快照已经变化或失效，请重新生成 dry-run 预览。', 'error');
        return;
      }
      const selected = this.plan.filter((row) => row.selected && this.isActionable(row));
      if (!selected.length) return;
      const targetSites = new Set(selected.map((row) => (
        row.direction === 'douban-bangumi' ? 'bangumi' : 'douban'
      )));
      if (
        config.media === 'game'
        && targetSites.has('douban')
        && !/(?:^|\.)douban\.com$/i.test(location.hostname)
      ) {
        this.log('同步到豆瓣游戏时，请从已登录的豆瓣页面打开本助手并重新执行。', 'error');
        return;
      }
      const executionLock = acquireExecutionLock();
      if (!executionLock.token) {
        const startedAt = Number(executionLock.existing?.startedAt || 0);
        const startedText = startedAt ? new Date(startedAt).toLocaleTimeString() : '稍早';
        this.log(`另一个页面自 ${startedText} 起正在执行同步，请等待其结束。`, 'error');
        return;
      }

      this.executing = true;
      this.controller = new TaskController();
      const controller = this.controller;
      this.elements.confirm.classList.remove('visible');
      this.elements.pause.disabled = false;
      this.elements.stop.disabled = false;
      this.elements.close.disabled = true;
      this.setBusy(true, '执行前核对登录账号…');
      this.renderPlan();
      this.log('正在执行只读账号核对，尚未写入收藏。');

      const client = new PoliteHttpClient({
        gapMs: 900,
        onRequest: ({ method, url }) => console.debug(SCRIPT_TAG, method, requestUrlForLog(url)),
      });
      const context = {
        client,
        controller,
        bangumiHost: profiles.bangumiHost,
        overwriteMetadata: config.overwriteMetadata,
        mediaKey: config.media,
      };
      let completed = 0;
      let failed = 0;
      let stopped = false;
      let writesStarted = false;
      const invalidatedTargetSites = new Set();

      try {
        refreshExecutionLock(executionLock.token);
        const verified = await verifyTargetAccounts(selected, profiles, context);
        const accountText = Object.entries(verified)
          .map(([site, userId]) => `${site === 'douban' ? '豆瓣' : 'Bangumi'} ${userId}`)
          .join('、');
        this.log(`账号核对通过：${accountText}。`, 'success');
        this.log(`开始真实写入，共 ${selected.length} 项。队列将严格顺序执行。`);
        writesStarted = true;

        for (let index = 0; index < selected.length; index += 1) {
          const row = selected[index];
          try {
            await controller.checkpoint();
            refreshExecutionLock(executionLock.token);
            row.state = 'running';
            row.error = '';
            this.progress(`写入 ${index + 1}/${selected.length} · 《${row.source.title}》`);
            this.renderRow(row);
            const targetSite = row.direction === 'douban-bangumi' ? 'bangumi' : 'douban';
            if (!invalidatedTargetSites.has(targetSite)) {
              invalidateCollectionSnapshots({
                site: targetSite,
                userId: targetSite === 'douban'
                  ? profiles.doubanUserId
                  : profiles.bangumiUserId,
                media: config.media,
              });
              invalidatedTargetSites.add(targetSite);
            }
            this.previewVerified = false;
            this.previewOriginText = '本轮真实写入已使相关收藏快照失效；请重新生成 dry-run 预览。';
            if (targetSite === 'bangumi') await writeBangumiCollection(row, context);
            else await writeDoubanCollection(row, context);
            row.state = 'success';
            row.selected = false;
            completed += 1;
            this.log(`${directionLabel(row.direction)} · 《${row.source.title}》完成。`, 'success');
          } catch (error) {
            if (controller.cancelled) {
              row.state = 'pending';
              row.error = '';
              this.renderRow(row);
              stopped = true;
              break;
            }
            row.state = 'error';
            row.error = error.message || String(error);
            failed += 1;
            this.log(`《${row.source.title}》失败：${row.error}`, 'error');
          }
          if (this.filter === 'selected' && !row.selected) this.renderRows();
          else this.renderRow(row);
          this.renderPlan({ refreshRows: false });
          if (stopped || controller.cancelled) {
            stopped = true;
            break;
          }
          if (index < selected.length - 1) {
            const base = config.writeDelaySeconds * 1000;
            const wait = randomBetween(Math.round(base * 0.85), Math.round(base * 1.2));
            this.progress(`礼貌等待 ${(wait / 1000).toFixed(1)} 秒后继续…`);
            await controlledSleep(wait, controller);
          }
        }
      } catch (error) {
        if (controller.cancelled) {
          stopped = true;
        } else {
          const phase = writesStarted ? '队列异常' : '写入前检查未通过';
          this.log(`${phase}：${error.message || String(error)}`, 'error');
        }
      } finally {
        releaseExecutionLock(executionLock.token);
        this.executing = false;
        this.controller = null;
        this.elements.pause.disabled = true;
        this.elements.pause.textContent = '暂停';
        this.elements.stop.disabled = true;
        this.elements.close.disabled = false;
        this.setBusy(false);
        this.renderCacheStatus();
        this.renderPlan();
      }

      if (stopped) {
        this.log('队列已停止；当前请求若已发出可能已完成，请重新生成 dry-run 核对。');
      } else if (writesStarted) {
        this.log(
          `本轮队列结束：成功 ${completed} 项，失败 ${failed} 项。建议重新生成 dry-run 核对结果。`,
          failed ? 'info' : 'success',
        );
      }
    }

    togglePause() {
      if (!this.controller || !this.executing) return;
      if (this.controller.paused) {
        this.controller.resume();
        this.elements.pause.textContent = '暂停';
        this.log('队列已继续。');
      } else {
        this.controller.pause();
        this.elements.pause.textContent = '继续';
        this.log('队列将在当前请求结束后暂停。');
      }
    }

    exportPlan() {
      if (!this.plan.length) return;
      const payload = {
        generatedAt: new Date().toISOString(),
        config: {
          direction: this.config.direction,
          media: this.config.media,
          statuses: this.config.statuses,
          previewMode: this.config.previewMode,
          overwriteMetadata: this.config.overwriteMetadata,
        },
        preview: {
          verifiedForExecution: this.previewVerified
            && snapshotReferencesStillCurrent(this.previewSnapshotRefs),
          origin: this.previewOriginText,
        },
        summary: summarizePlan(this.plan),
        rows: this.plan,
      };
      this.downloadJson(
        payload,
        `douban-bangumi-dry-run-${new Date().toISOString().slice(0, 10)}.json`,
      );
    }
  }

  const app = new SyncApp();
  app.mount();
  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('打开豆瓣 ↔ Bangumi 同步助手', () => app.open());
  }
})();
