// ==UserScript==
// @name         VNDB Steam 信息助手
// @namespace    https://vndb.org/
// @version      6.1.0
// @description  在 VNDB 页面极速实时显示 Steam 多区价格、折扣、史低参考、好评率与库存状态，跨标签秒读超大库存并支持轻量自动标记与分类
// @author       dtq1997
// @match        *://vndb.org/*
// @icon         https://vndb.org/favicon.ico
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @connect      api.vndb.org
// @connect      api.steampowered.com
// @connect      store.steampowered.com
// @connect      dtq1997.github.io
// @license      MIT
// @run-at       document-idle
// @downloadURL  https://update.greasyfork.org/scripts/561844/VNDB%20Steam%20%E4%BF%A1%E6%81%AF%E5%8A%A9%E6%89%8B.user.js
// @updateURL    https://update.greasyfork.org/scripts/561844/VNDB%20Steam%20%E4%BF%A1%E6%81%AF%E5%8A%A9%E6%89%8B.meta.js
// ==/UserScript==

(() => {
  'use strict';

  // ==========================================================================
  // 1. 常量、商店地区表与设置管理（对齐 game-archive 架构）
  // ==========================================================================

  const SCRIPT_VERSION = '6.1.0';
  const SETTINGS_KEY = 'vndb_steam_v6_settings';
  const LEGACY_SETTINGS_KEY = 'vndb_steam_settings';
  const LEGACY_V60_MAP_KEY = 'vndb_steam_v6_map';

  const PRICE_TTL_MS = 3 * 60 * 1000;          // 实时价格跨标签短缓存 3 分钟（折扣结束自动失效）
  const OWNED_TTL_MS = 15 * 60 * 1000;         // Steam 超大库存跨标签缓存 15 分钟（过期后后台静默刷新）
  const STATIC_INDEX_TTL_MS = 12 * 3600 * 1000;// 全站 VNDB->Steam 静态索引缓存 12 小时（过期后后台静默刷新）
  const LOWS_TTL_MS = 12 * 3600 * 1000;        // game-archive 史低静态库缓存 12 小时
  const DELTA_HIT_TTL_SEC = 7 * 86400;         // 增量/降级映射缓存（命中 7 天，未命中 1 天）
  const DELTA_MISS_TTL_SEC = 86400;

  const VNDB_INDEX_URL = 'https://dtq1997.github.io/vndb-steam-helper/vndb_steam_index.json';
  const LOWS_URL = 'https://dtq1997.github.io/game-archive/data/price_lows.json';

  const HTTP_TIMEOUT_MS = 12000;
  const VNDB_VN_CHUNK = 50;
  const VNDB_REL_CHUNK = 50;
  const STEAM_BATCH_SIZE = 80;
  const STEAM_CONCURRENCY = 2;

  const REGIONS = [
    { key: 'cn', cc: 'CN', lang: 'schinese', cur: 'CNY', sym: '¥', name: '中国大陆', short: '国区', whole: false, quick: true, lowKey: 'cn' },
    { key: 'hk', cc: 'HK', lang: 'tchinese', cur: 'HKD', sym: 'HK$', name: '中国香港', short: '港区', whole: false, quick: true, lowKey: 'hk' },
    { key: 'tw', cc: 'TW', lang: 'tchinese', cur: 'TWD', sym: 'NT$', name: '中国台湾', short: '台区', whole: true, quick: true },
    { key: 'jp', cc: 'JP', lang: 'japanese', cur: 'JPY', sym: 'JP¥', name: '日本', short: '日区', whole: true, quick: true, lowKey: 'jp' },
    { key: 'us', cc: 'US', lang: 'english', cur: 'USD', sym: '$', name: '美国', short: '美区', whole: false, quick: true, lowKey: 'us' },
    { key: 'eu', cc: 'DE', lang: 'english', cur: 'EUR', sym: '€', name: '欧元区（德）', short: '欧区', whole: false },
    { key: 'gb', cc: 'GB', lang: 'english', cur: 'GBP', sym: '£', name: '英国', short: '英区', whole: false },
    { key: 'kr', cc: 'KR', lang: 'english', cur: 'KRW', sym: '₩', name: '韩国', short: '韩区', whole: true },
    { key: 'ru', cc: 'RU', lang: 'english', cur: 'RUB', sym: '₽', name: '俄罗斯', short: '俄区', whole: true },
    { key: 'ua', cc: 'UA', lang: 'english', cur: 'UAH', sym: '₴', name: '乌克兰', short: '乌区', whole: true },
    { key: 'sg', cc: 'SG', lang: 'english', cur: 'SGD', sym: 'S$', name: '新加坡', short: '新坡', whole: false },
    { key: 'my', cc: 'MY', lang: 'english', cur: 'MYR', sym: 'RM', name: '马来西亚', short: '马区', whole: false },
    { key: 'th', cc: 'TH', lang: 'english', cur: 'THB', sym: '฿', name: '泰国', short: '泰区', whole: false },
    { key: 'id', cc: 'ID', lang: 'english', cur: 'IDR', sym: 'Rp', name: '印度尼西亚', short: '印尼', whole: true },
    { key: 'vn', cc: 'VN', lang: 'english', cur: 'VND', sym: '₫', name: '越南', short: '越区', whole: true },
    { key: 'in', cc: 'IN', lang: 'english', cur: 'INR', sym: '₹', name: '印度', short: '印区', whole: true },
    { key: 'au', cc: 'AU', lang: 'english', cur: 'AUD', sym: 'A$', name: '澳大利亚', short: '澳区', whole: false },
    { key: 'ca', cc: 'CA', lang: 'english', cur: 'CAD', sym: 'CA$', name: '加拿大', short: '加区', whole: false },
    { key: 'br', cc: 'BR', lang: 'english', cur: 'BRL', sym: 'R$', name: '巴西', short: '巴区', whole: false },
    { key: 'tr', cc: 'TR', lang: 'english', cur: 'USD', sym: '$', name: '土耳其 (USD)', short: '土区', whole: false },
    { key: 'ar', cc: 'AR', lang: 'english', cur: 'USD', sym: '$', name: '阿根廷 (USD)', short: '阿区', whole: false },
    { key: 'kz', cc: 'KZ', lang: 'english', cur: 'KZT', sym: '₸', name: '哈萨克斯坦', short: '哈区', whole: true },
    { key: 'pl', cc: 'PL', lang: 'english', cur: 'PLN', sym: 'zł', name: '波兰', short: '波区', whole: false },
  ];
  const REGION_MAP = new Map(REGIONS.map((r) => [r.key, r]));

  const DEFAULT_SETTINGS = {
    region: 'cn',
    showPriceLows: true,
    showAltPriceOnLock: true,
    hideExtrasInList: true,
    showTooltip: true,
    autoMarkObtained: false,
    vndbApiToken: '',
    autoLabelAllOwnedEnabled: false,
    autoLabelAllOwnedId: '',
    autoLabelLockedEnabled: false,
    autoLabelLockedId: '',
    autoLabelDelistedEnabled: false,
    autoLabelDelistedId: '',
  };

  function loadSettings() {
    let saved = null;
    try {
      const raw = GM_getValue(SETTINGS_KEY, '');
      if (raw) saved = JSON.parse(raw);
    } catch (_) {}

    if (!saved) {
      try {
        const legacyRaw = localStorage.getItem(LEGACY_SETTINGS_KEY);
        if (legacyRaw) {
          const legacy = JSON.parse(legacyRaw);
          saved = {
            autoMarkObtained: Boolean(legacy.autoMarkObtained),
            vndbApiToken: String(legacy.vndbApiToken || ''),
            autoLabelAllOwnedEnabled: Boolean(legacy.autoLabelAllOwnedEnabled),
            autoLabelAllOwnedId: String(legacy.autoLabelAllOwnedId || ''),
            autoLabelLockedEnabled: Boolean(legacy.autoLabelLockedEnabled),
            autoLabelLockedId: String(legacy.autoLabelLockedId || ''),
            autoLabelDelistedEnabled: Boolean(legacy.autoLabelDelistedEnabled),
            autoLabelDelistedId: String(legacy.autoLabelDelistedId || ''),
          };
          GM_setValue(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...saved }));
          try {
            GM_listValues()
              .filter((k) => k.startsWith('vndb_steam_v26_'))
              .forEach((k) => GM_deleteValue(k));
          } catch (_) {}
        }
      } catch (_) {}
    }

    // 清理 v6.0 迁入 IndexedDB 后的旧 GM 映射键
    try {
      if (GM_getValue(LEGACY_V60_MAP_KEY, '')) GM_deleteValue(LEGACY_V60_MAP_KEY);
    } catch (_) {}

    const merged = { ...DEFAULT_SETTINGS, ...(saved || {}) };
    if (!REGION_MAP.has(merged.region)) merged.region = 'cn';
    return merged;
  }

  function saveSettings() {
    try {
      GM_setValue(SETTINGS_KEY, JSON.stringify(state.settings));
    } catch (_) {}
  }

  // ==========================================================================
  // 2. 运行时状态与通用工具
  // ==========================================================================

  const state = {
    settings: loadSettings(),
    ownedSet: new Set(),
    wishlistSet: new Set(),
    steamLoggedIn: null,
    staticIndex: null,          // { max_vid, max_rid, vn, k, fetchedAt }
    staticRelLookup: null,      // 延迟构建的 rid -> appids[] 倒排表
    deltaMap: null,             // { v: {}, r: {} } 存 IndexedDB
    priceLows: null,
    priceLowsSince: '',
    livePrices: new Map(),      // `${reg}:${appid}` -> SteamItem
    vnReleaseMap: new Map(),    // vid -> [{ rid, steamIds }]
    pageTargets: null,
    userId: null,
    userLabels: null,
    confirmedRids: new Set(),   // 已持久化确认的 rlist rid（跨刷新免复查）
    confirmedRidsUser: null,
    sessionPatchedVns: new Set(),
    hoverFetching: new Map(),   // `${reg}:${appid}` -> Promise
    runToken: 0,
    rateLimited: false,
    lastElapsedMs: 0,
    popoverOpen: false,
    regionMenuOpen: false,
    activeTab: 'display',
    uiState: 'idle',
  };

  function getRegion(key = state.settings.region) {
    return REGION_MAP.get(key) || REGIONS[0];
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function chunkArray(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  async function runPool(items, concurrency, worker) {
    const queue = [...items];
    const runners = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        await worker(next);
      }
    });
    await Promise.all(runners);
  }

  function formatCents(cents, region) {
    if (!Number.isFinite(cents) || cents <= 0) return '';
    const main = cents / 100;
    return region.whole
      ? `${region.sym}${Math.round(main).toLocaleString('en-US')}`
      : `${region.sym}${main.toFixed(2).replace(/\.00$/, '')}`;
  }

  function formatLowVal(rawVal, region) {
    if (!Number.isFinite(rawVal) || rawVal <= 0) return '';
    return region.whole
      ? `${region.sym}${Math.round(rawVal).toLocaleString('en-US')}`
      : formatCents(rawVal, region);
  }

  function formatEndDate(endTs) {
    if (!endTs || endTs <= 0) return '';
    const d = new Date(endTs * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function kindCodeToType(code) {
    if (code === 1) return 'dlc';
    if (code === 2) return 'music';
    if (code === 3) return 'demo';
    return 'game';
  }

  function getIndexAppType(appid) {
    const code = state.staticIndex?.k?.[String(appid)];
    return kindCodeToType(code);
  }

  // ==========================================================================
  // 3. 网络请求层（严格超时、错误分类、内容类型校验）
  // ==========================================================================

  function gmRequestJson(url, opts = {}) {
    const timeoutMs = opts.timeoutMs || HTTP_TIMEOUT_MS;
    return new Promise((resolve) => {
      let settled = false;
      let reqHandle = null;
      const done = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };

      const timer = setTimeout(() => {
        try { reqHandle?.abort?.(); } catch (_) {}
        done({ ok: false, kind: 'timeout', status: 0, error: '请求超时' });
      }, timeoutMs);

      try {
        reqHandle = GM_xmlhttpRequest({
          method: opts.method || 'GET',
          url,
          headers: opts.headers || {},
          data: opts.body ?? null,
          timeout: timeoutMs,
          onload(resp) {
            const status = resp.status || 0;
            if (status === 429) {
              done({ ok: false, kind: 'rate_limit', status: 429, error: '触发接口限流 (429)' });
              return;
            }
            if (status < 200 || status >= 300) {
              done({ ok: false, kind: 'http', status, error: `HTTP ${status}`, text: resp.responseText || '' });
              return;
            }
            if (status === 204 || !resp.responseText) {
              done({ ok: true, kind: 'ok', status, data: null });
              return;
            }
            const ct = (resp.responseHeaders || '').toLowerCase();
            const text = resp.responseText.trim();
            if (ct && !ct.includes('json') && !text.startsWith('{') && !text.startsWith('[')) {
              done({ ok: false, kind: 'parse', status, error: '返回非 JSON 内容' });
              return;
            }
            try {
              done({ ok: true, kind: 'ok', status, data: JSON.parse(text) });
            } catch (_) {
              done({ ok: false, kind: 'parse', status, error: 'JSON 解析失败' });
            }
          },
          ontimeout() {
            done({ ok: false, kind: 'timeout', status: 0, error: '请求超时' });
          },
          onerror() {
            done({ ok: false, kind: 'network', status: 0, error: '网络连接失败' });
          },
        });
      } catch (err) {
        done({ ok: false, kind: 'network', status: 0, error: err?.message || '请求异常' });
      }
    });
  }

  // ==========================================================================
  // 4. 统一跨标签 IndexedDB 存储层（单连接复用，零油猴同步存储负担）
  // ==========================================================================

  let idbConnPromise = null;

  function getIdb() {
    if (idbConnPromise) return idbConnPromise;
    idbConnPromise = new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      try {
        const req = indexedDB.open('vndb_steam_helper_v6', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onclose = () => { idbConnPromise = null; };
          resolve(db);
        };
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return idbConnPromise;
  }

  async function idbGet(key) {
    const db = await getIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function idbSet(key, val) {
    const db = await getIdb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  async function idbDelete(key) {
    const db = await getIdb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  // --- 4.1 全站 VNDB->Steam 静态索引（117 KB gzip，JSON 字符串存 IDB 以绕开慢速嵌套克隆） ---
  async function fetchRemoteVndbIndex() {
    const res = await gmRequestJson(VNDB_INDEX_URL, { timeoutMs: 15000 });
    if (res.ok && res.data && typeof res.data.vn === 'object') {
      const obj = {
        max_vid: Number(res.data.max_vid || 0),
        max_rid: Number(res.data.max_rid || 0),
        vn: res.data.vn,
        k: res.data.k || {},
        updated_at: res.data.updated_at || '',
        fetchedAt: Date.now(),
      };
      state.staticIndex = obj;
      state.staticRelLookup = null;
      await idbSet('vndb_index_raw', { json: JSON.stringify(obj), fetchedAt: obj.fetchedAt });
      return obj;
    }
    return null;
  }

  async function loadVndbStaticIndex(forceFresh = false) {
    if (state.staticIndex && !forceFresh) return state.staticIndex;
    if (!forceFresh) {
      const cached = await idbGet('vndb_index_raw');
      if (cached && typeof cached.json === 'string') {
        try {
          const parsed = JSON.parse(cached.json);
          if (parsed && parsed.vn) {
            state.staticIndex = parsed;
            state.staticRelLookup = null;
            if (Date.now() - (cached.fetchedAt || 0) >= STATIC_INDEX_TTL_MS) {
              fetchRemoteVndbIndex();
            }
            return state.staticIndex;
          }
        } catch (_) {}
      }
    }
    return fetchRemoteVndbIndex();
  }

  function getStaticRelLookup() {
    if (!state.staticIndex) return null;
    if (state.staticRelLookup) return state.staticRelLookup;
    const map = new Map();
    for (const rels of Object.values(state.staticIndex.vn)) {
      for (const [rn, aids] of rels) {
        const key = String(rn);
        const existing = map.get(key);
        if (!existing) {
          map.set(key, aids.map(String));
        } else {
          for (const a of aids) {
            const s = String(a);
            if (!existing.includes(s)) existing.push(s);
          }
        }
      }
    }
    state.staticRelLookup = map;
    return map;
  }

  // --- 4.2 增量/降级 VN 映射缓存（无 4,000 条上限） ---
  async function loadDeltaMap() {
    if (state.deltaMap) return state.deltaMap;
    const cached = await idbGet('vn_map_delta');
    state.deltaMap = (cached && cached.v && cached.r) ? cached : { v: {}, r: {} };
    return state.deltaMap;
  }

  async function saveDeltaMap() {
    if (!state.deltaMap) return;
    await idbSet('vn_map_delta', state.deltaMap);
  }

  function readDeltaVn(vid) {
    const e = state.deltaMap?.v?.[vid];
    if (!e || !e.t) return null;
    const ttl = (e.r && e.r.length > 0) ? DELTA_HIT_TTL_SEC : DELTA_MISS_TTL_SEC;
    if (Math.floor(Date.now() / 1000) - e.t > ttl) return null;
    return e.r.map(([rid, appids]) => ({ rid: String(rid), steamIds: appids.map(String) }));
  }

  function readDeltaRel(rid) {
    const e = state.deltaMap?.r?.[rid];
    if (!e || !e.t) return null;
    const ttl = (e.a && e.a.length > 0) ? DELTA_HIT_TTL_SEC : DELTA_MISS_TTL_SEC;
    if (Math.floor(Date.now() / 1000) - e.t > ttl) return null;
    return e.a.map(String);
  }

  // --- 4.3 跨标签共享实时价格短缓存（3 分钟 TTL，折扣截止自动过期） ---
  const loadedPriceRegions = new Set();

  function isFreshPrice(item, nowMs) {
    if (!item || !item.fetchedAt || item.status === 'error' || item.lazy) return false;
    if (nowMs - item.fetchedAt > PRICE_TTL_MS) return false;
    if (item.discount > 0 && item.endTs > 0 && item.endTs * 1000 <= nowMs) return false;
    return true;
  }

  async function hydrateRegionPriceCache(regKey) {
    if (loadedPriceRegions.has(regKey)) return;
    loadedPriceRegions.add(regKey);
    const saved = await idbGet(`prices_${regKey}`);
    if (!saved || typeof saved !== 'object') return;
    const now = Date.now();
    for (const [aid, item] of Object.entries(saved)) {
      if (isFreshPrice(item, now)) {
        state.livePrices.set(`${regKey}:${aid}`, item);
      }
    }
  }

  let priceFlushTimer = null;
  function schedulePersistPrices(regKey) {
    clearTimeout(priceFlushTimer);
    priceFlushTimer = setTimeout(() => {
      const now = Date.now();
      const bucket = {};
      const prefix = `${regKey}:`;
      for (const [k, item] of state.livePrices.entries()) {
        if (k.startsWith(prefix) && isFreshPrice(item, now)) {
          bucket[k.slice(prefix.length)] = item;
        }
      }
      idbSet(`prices_${regKey}`, bucket);
    }, 300);
  }

  async function clearRegionPriceCache(regKey) {
    const prefix = `${regKey}:`;
    for (const k of [...state.livePrices.keys()]) {
      if (k.startsWith(prefix)) state.livePrices.delete(k);
    }
    loadedPriceRegions.delete(regKey);
    await idbDelete(`prices_${regKey}`);
  }

  // --- 4.4 game-archive 史低库（JSON 字符串存 IDB，极速解析 + stale-while-revalidate） ---
  async function fetchRemotePriceLows() {
    const res = await gmRequestJson(LOWS_URL, { timeoutMs: 15000 });
    if (res.ok && res.data && typeof res.data.steam === 'object') {
      state.priceLows = res.data.steam;
      state.priceLowsSince = res.data.since || '';
      await idbSet('price_lows_raw', {
        json: JSON.stringify(res.data.steam),
        since: res.data.since || '',
        fetchedAt: Date.now(),
      });
      return state.priceLows;
    }
    return state.priceLows;
  }

  async function loadPriceLows(forceFresh = false) {
    if (!state.settings.showPriceLows) return null;
    if (state.priceLows && !forceFresh) return state.priceLows;
    if (!forceFresh) {
      const cached = await idbGet('price_lows_raw');
      if (cached && typeof cached.json === 'string') {
        try {
          state.priceLows = JSON.parse(cached.json);
          state.priceLowsSince = cached.since || '';
          if (Date.now() - (cached.fetchedAt || 0) >= LOWS_TTL_MS) {
            fetchRemotePriceLows();
          }
          return state.priceLows;
        } catch (_) {}
      }
    }
    return fetchRemotePriceLows();
  }

  // --- 4.5 持久化已确认的 Obtained Release 记录（按 VNDB 用户隔离） ---
  async function loadConfirmedRids(uid) {
    if (!uid) return state.confirmedRids;
    if (state.confirmedRidsUser === uid) return state.confirmedRids;
    const saved = await idbGet(`rlist_done_${uid}`);
    state.confirmedRids = new Set(Array.isArray(saved?.rids) ? saved.rids.map(String) : []);
    state.confirmedRidsUser = uid;
    return state.confirmedRids;
  }

  async function persistConfirmedRids(uid) {
    if (!uid) return;
    await idbSet(`rlist_done_${uid}`, { rids: [...state.confirmedRids], updatedAt: Date.now() });
  }

  // ==========================================================================
  // 5. Steam 实时批量查价引擎（IStoreBrowseService/GetItems/v1，双路并发）
  // ==========================================================================

  function extractSteamType(rawType) {
    if (rawType == null) return 'unknown';
    if (rawType === 0) return 'game';
    if (rawType === 4) return 'dlc';
    if (rawType === 1) return 'demo';
    if (rawType === 11) return 'music';
    return 'other';
  }

  function isStandaloneOption(it, opt) {
    if (!opt || !opt.packageid || opt.bundleid) return false;
    if (!(Number(opt.final_price_in_cents) > 0)) return false;
    if (opt.recurrence_info || (opt.package_group || '').toLowerCase() === 'subscriptions') return false;
    if (it.type !== 4 && (opt.package_group || '').toLowerCase() === 'codpoints') return false;
    const games = Number(opt.included_game_count || 0);
    if (it.type === 4 || it.type === 11) return games === 0;
    return games <= 1 && !(it.type === 0 && opt.included_game_count === 0);
  }

  function parseGetItemsEntry(it, region) {
    const appid = String(it.id || it.appid);
    const type = extractSteamType(it.type);
    const rev = it.reviews?.summary_filtered || null;
    const plat = it.platforms || null;
    const base = {
      appid,
      name: it.name || '',
      type,
      region: region.key,
      status: 'unavailable',
      final: 0,
      orig: 0,
      discount: 0,
      endTs: 0,
      bundleId: null,
      bundleName: '',
      altRegion: null,
      altPriceText: '',
      revPct: rev?.review_count ? Number(rev.percent_positive || 0) : null,
      revCnt: rev?.review_count ? Number(rev.review_count) : 0,
      deck: Number(plat?.steam_deck_compat_category || 0),
      mac: Boolean(plat?.mac),
      fetchedAt: Date.now(),
    };

    if (!it.visible || it.success === 15) return base;

    const opts = [it.best_purchase_option, ...(it.purchase_options || [])].filter(Boolean);
    const isComingSoon = Boolean(it.is_coming_soon || it.release?.is_coming_soon);
    const hasFreeLicense = opts.some(
      (o) => o.is_free_license && !o.free_with_master_sub_appid && String(o.final_price_in_cents) === '0'
    );
    const standalone = opts.find((o) => isStandaloneOption(it, o));

    if (standalone) {
      const finalC = parseInt(standalone.final_price_in_cents, 10) || 0;
      const origC = parseInt(standalone.original_price_in_cents || 0, 10) || finalC;
      const disc = parseInt(standalone.discount_pct || 0, 10) || 0;
      const endTs = parseInt(standalone.active_discounts?.[0]?.discount_end_date || 0, 10) || 0;
      const validSale = disc > 0 && origC > finalC;
      return {
        ...base,
        status: isComingSoon ? 'preorder' : 'released',
        final: finalC,
        orig: validSale ? origC : finalC,
        discount: validSale ? disc : 0,
        endTs: validSale ? endTs : 0,
      };
    }

    if (it.is_free || hasFreeLicense) {
      return { ...base, status: isComingSoon ? 'soon' : 'free' };
    }
    if (isComingSoon) {
      return { ...base, status: 'soon' };
    }

    const bundleOpt = opts.find(
      (o) => o.bundleid && Number(o.final_price_in_cents) > 0 && !o.recurrence_info
    );
    if (bundleOpt) {
      const finalC = parseInt(bundleOpt.final_price_in_cents, 10) || 0;
      const origC = parseInt(bundleOpt.original_price_in_cents || 0, 10) || finalC;
      const disc = parseInt(bundleOpt.discount_pct || 0, 10) || 0;
      const endTs = parseInt(bundleOpt.active_discounts?.[0]?.discount_end_date || 0, 10) || 0;
      const validSale = disc > 0 && origC > finalC;
      return {
        ...base,
        status: 'bundle',
        final: finalC,
        orig: validSale ? origC : finalC,
        discount: validSale ? disc : 0,
        endTs: validSale ? endTs : 0,
        bundleId: bundleOpt.bundleid,
        bundleName: bundleOpt.purchase_option_name || '',
      };
    }

    return { ...base, status: 'visible_no_offer' };
  }

  async function fetchGetItemsSingleRegion(appids, region, withMeta = true, onChunk = null) {
    const resultMap = new Map();
    let allOk = true;
    let rateLimited = false;
    const chunks = chunkArray(appids, STEAM_BATCH_SIZE);
    let doneCount = 0;

    await runPool(chunks, STEAM_CONCURRENCY, async (chunk) => {
      if (rateLimited) return;
      const payload = {
        ids: chunk.map((a) => ({ appid: parseInt(a, 10) })),
        context: { language: region.lang, country_code: region.cc, steam_realm: 1 },
        data_request: {
          include_release: true,
          include_all_purchase_options: true,
          ...(withMeta ? { include_reviews: true, include_platforms: true } : {}),
        },
      };
      const url = `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(payload))}`;
      const res = await gmRequestJson(url, { timeoutMs: HTTP_TIMEOUT_MS });
      if (!res.ok) {
        allOk = false;
        if (res.kind === 'rate_limit') rateLimited = true;
        return;
      }
      const items = res.data?.response?.store_items;
      if (!Array.isArray(items)) {
        allOk = false;
        return;
      }
      for (const it of items) {
        if (!it || (it.item_type != null && it.item_type !== 0)) continue;
        const reqId = String(it.id || it.appid || '');
        if (!reqId || reqId === '0') continue;
        if (it.success !== 15 && ((it.success != null && it.success !== 1) || typeof it.visible !== 'boolean')) {
          continue;
        }
        resultMap.set(reqId, parseGetItemsEntry(it, region));
      }
      doneCount += chunk.length;
      if (onChunk && chunks.length > 1) onChunk(doneCount, appids.length);
    });
    return { ok: allOk, rateLimited, map: resultMap };
  }

  function formatAltPrice(parsed, altReg) {
    const code = altReg.cc;
    if (parsed.status === 'free') return `${code} 免费`;
    if (parsed.status === 'soon') return `${code} 即将推出`;
    const priceStr = formatCents(parsed.final, altReg);
    if (!priceStr) return `${code} 在售`;
    return parsed.discount > 0 ? `${code} -${parsed.discount}% ${priceStr}` : `${code} ${priceStr}`;
  }

  function isAvailableStatus(st) {
    return st === 'released' || st === 'preorder' || st === 'free' || st === 'soon' || st === 'bundle';
  }

  function buildFastOwnedStub(appid, regionKey) {
    return {
      appid: String(appid),
      name: '',
      type: getIndexAppType(appid),
      region: regionKey,
      status: 'owned_fast',
      final: 0,
      orig: 0,
      discount: 0,
      endTs: 0,
      lazy: true,
      fetchedAt: Date.now(),
    };
  }

  async function fetchSteamPricesLive(rawAppIds, regionKey, forceFresh = false, onProgress = null) {
    await hydrateRegionPriceCache(regionKey);
    const primaryReg = getRegion(regionKey);
    const uniqueIds = [...new Set(rawAppIds.map(String).filter((s) => /^\d+$/.test(s)))];
    const out = new Map();
    const toFetch = [];
    const now = Date.now();

    for (const aid of uniqueIds) {
      if (!forceFresh) {
        const cached = state.livePrices.get(`${regionKey}:${aid}`);
        if (cached && isFreshPrice(cached, now)) {
          out.set(aid, cached);
          continue;
        }
      }
      toFetch.push(aid);
    }

    if (toFetch.length === 0) return { map: out, rateLimited: false, partialError: false };

    const primaryRes = await fetchGetItemsSingleRegion(toFetch, primaryReg, true, onProgress);
    const unresolved = [];
    let anyCachedWrite = false;

    for (const aid of toFetch) {
      const item = primaryRes.map.get(aid);
      if (!item) {
        out.set(aid, { appid: aid, type: 'unknown', region: regionKey, status: 'error', fetchedAt: Date.now() });
        continue;
      }
      if (isAvailableStatus(item.status)) {
        out.set(aid, item);
        state.livePrices.set(`${regionKey}:${aid}`, item);
        anyCachedWrite = true;
      } else {
        out.set(aid, item);
        unresolved.push(aid);
      }
    }

    let fallbackOk = true;
    let fallbackRateLimited = primaryRes.rateLimited;

    if (unresolved.length > 0 && !fallbackRateLimited) {
      // 单波并行复核参考区（US/HK/JP 同时发），将锁区与下架判定延迟砍半
      const fbRegs = ['us', 'hk', 'jp']
        .filter((k) => k !== primaryReg.key)
        .map((k) => getRegion(k));

      const waveResList = await Promise.all(fbRegs.map((fbReg) => fetchGetItemsSingleRegion(unresolved, fbReg, true)));
      for (const fbRes of waveResList) {
        if (!fbRes.ok) fallbackOk = false;
        if (fbRes.rateLimited) fallbackRateLimited = true;
      }

      if (!fallbackRateLimited) {
        for (const aid of unresolved) {
          const curItem = out.get(aid);
          let matchedReg = null;
          let matchedItem = null;
          let allWaveAnswered = true;
          for (let i = 0; i < fbRegs.length; i++) {
            const fbItem = waveResList[i].map.get(aid);
            if (!fbItem) allWaveAnswered = false;
            if (!matchedItem && fbItem && isAvailableStatus(fbItem.status)) {
              matchedReg = fbRegs[i];
              matchedItem = fbItem;
            }
          }
          if (matchedItem) {
            const lockedItem = {
              ...curItem,
              name: curItem.name || matchedItem.name,
              type: (matchedItem.type !== 'other' && matchedItem.type !== 'unknown') ? matchedItem.type : curItem.type,
              status: 'locked',
              altRegion: matchedReg.key,
              altPriceText: formatAltPrice(matchedItem, matchedReg),
              revPct: curItem.revPct ?? matchedItem.revPct,
              revCnt: Math.max(curItem.revCnt || 0, matchedItem.revCnt || 0),
              deck: curItem.deck || matchedItem.deck,
              mac: curItem.mac || matchedItem.mac,
              fetchedAt: Date.now(),
            };
            out.set(aid, lockedItem);
            state.livePrices.set(`${regionKey}:${aid}`, lockedItem);
            anyCachedWrite = true;
          } else if (fallbackOk && allWaveAnswered) {
            const delistedItem = { ...curItem, status: 'delisted', fetchedAt: Date.now() };
            out.set(aid, delistedItem);
            state.livePrices.set(`${regionKey}:${aid}`, delistedItem);
            anyCachedWrite = true;
          } else {
            out.set(aid, { ...curItem, status: 'error', fetchedAt: Date.now() });
          }
        }
      } else {
        for (const aid of unresolved) {
          out.set(aid, { ...out.get(aid), status: 'error', fetchedAt: Date.now() });
        }
      }
    }

    if (anyCachedWrite) schedulePersistPrices(regionKey);
    return { map: out, rateLimited: fallbackRateLimited, partialError: !primaryRes.ok || !fallbackOk };
  }

  // ==========================================================================
  // 6. Steam 超大库存 & 愿望单（跨标签 IndexedDB + 后台静默更新）
  // ==========================================================================

  async function fetchSteamUserDataRemote() {
    const res = await gmRequestJson('https://store.steampowered.com/dynamicstore/userdata/', { timeoutMs: 12000 });
    if (res.ok && res.data && Array.isArray(res.data.rgOwnedApps)) {
      const owned = res.data.rgOwnedApps.map(Number).filter(Number.isFinite);
      const wishlist = Array.isArray(res.data.rgWishlist) ? res.data.rgWishlist.map(Number).filter(Number.isFinite) : [];
      const prevOwnedSize = state.ownedSet.size;
      state.ownedSet = new Set(owned);
      state.wishlistSet = new Set(wishlist);
      state.steamLoggedIn = owned.length > 0 || wishlist.length > 0;
      await idbSet('steam_user_bin', {
        owned: new Uint32Array(owned),
        wishlist: new Uint32Array(wishlist),
        loggedIn: state.steamLoggedIn,
        fetchedAt: Date.now(),
      });
      return { ok: true, changed: owned.length !== prevOwnedSize };
    }
    if (state.ownedSet.size === 0) state.steamLoggedIn = false;
    return { ok: false, changed: false };
  }

  async function loadSteamUserData(forceFresh = false, onBgUpdated = null) {
    if (!forceFresh) {
      const cached = await idbGet('steam_user_bin');
      if (cached && cached.owned && cached.owned.length != null) {
        state.ownedSet = new Set(cached.owned);
        state.wishlistSet = new Set(cached.wishlist || []);
        state.steamLoggedIn = Boolean(cached.loggedIn);
        if (Date.now() - (cached.fetchedAt || 0) >= OWNED_TTL_MS) {
          fetchSteamUserDataRemote().then((r) => {
            if (r.ok && r.changed && onBgUpdated) onBgUpdated();
          });
        }
        return true;
      }
    }
    const r = await fetchSteamUserDataRemote();
    return r.ok;
  }

  // ==========================================================================
  // 7. VNDB 映射解析（全站静态索引优先 → 仅增量新作或离线时查 Kana API）
  // ==========================================================================

  function extractSteamIdsFromExtlinks(extlinks) {
    const ids = new Set();
    for (const el of (extlinks || [])) {
      if (el?.name === 'steam' && /^\d+$/.test(String(el.id || ''))) {
        ids.add(String(el.id));
      } else if (typeof el?.url === 'string' && el.url.includes('store.steampowered.com/app/')) {
        const m = el.url.match(/store\.steampowered\.com\/app\/(\d+)/);
        if (m) ids.add(m[1]);
      }
    }
    return [...ids];
  }

  async function resolveVnSteamMappings(vids, forceFresh = false, onProgress = null, onChunkReady = null) {
    await loadDeltaMap();
    const idx = forceFresh ? null : state.staticIndex;
    const result = new Map();
    const needApi = [];

    for (const vid of vids) {
      if (!forceFresh) {
        if (idx && idx.vn) {
          const hit = idx.vn[vid];
          if (hit) {
            const rels = hit.map(([rn, aids]) => ({ rid: String(rn), steamIds: aids.map(String) }));
            result.set(vid, rels);
            state.vnReleaseMap.set(vid, rels);
            continue;
          }
          // 若 vid <= 静态索引水位，则确认当前无 Steam 发行（0 次 VNDB 请求）
          if (idx.max_vid > 0 && Number(vid) <= idx.max_vid) {
            result.set(vid, []);
            state.vnReleaseMap.set(vid, []);
            continue;
          }
        }
        const delta = readDeltaVn(vid);
        if (delta !== null) {
          result.set(vid, delta);
          state.vnReleaseMap.set(vid, delta);
          continue;
        }
      }
      needApi.push(vid);
    }

    if (result.size > 0 && onChunkReady) {
      await onChunkReady(new Map(result));
    }
    if (needApi.length === 0) return { map: result, rateLimited: false, apiCalls: 0 };

    let rateLimited = false;
    let dirty = false;
    let apiCalls = 0;
    const chunks = chunkArray(needApi, VNDB_VN_CHUNK);
    let chunkIdx = 0;

    for (const chunk of chunks) {
      if (rateLimited) break;
      chunkIdx += 1;
      if (onProgress && chunks.length > 1) onProgress(chunkIdx, chunks.length);
      const chunkSet = new Set(chunk);
      const chunkCollector = new Map(chunk.map((v) => [v, new Map()]));
      const vnFilter = chunk.length === 1
        ? ['id', '=', `v${chunk[0]}`]
        : ['or', ...chunk.map((v) => ['id', '=', `v${v}`])];

      let page = 1;
      let chunkOk = true;
      while (page <= 10) {
        apiCalls += 1;
        const res = await gmRequestJson('https://api.vndb.org/kana/release', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filters: ['and', ['extlink', '=', 'steam'], ['vn', '=', vnFilter]],
            fields: 'id, vns.id, extlinks{name,id,url}, released',
            results: 100,
            page,
          }),
        });
        if (!res.ok) {
          chunkOk = false;
          if (res.kind === 'rate_limit') rateLimited = true;
          break;
        }
        const rows = res.data?.results || [];
        for (const rel of rows) {
          const rid = String(rel.id || '').replace(/^r/, '');
          const sids = extractSteamIdsFromExtlinks(rel.extlinks);
          if (!rid || sids.length === 0) continue;
          for (const vnObj of (rel.vns || [])) {
            const vid = String(vnObj.id || '').replace(/^v/, '');
            if (!chunkSet.has(vid)) continue;
            const relMap = chunkCollector.get(vid);
            if (!relMap.has(rid)) relMap.set(rid, new Set());
            sids.forEach((s) => relMap.get(rid).add(s));
          }
        }
        if (!res.data?.more) break;
        page += 1;
      }

      if (chunkOk) {
        const nowSec = Math.floor(Date.now() / 1000);
        const chunkOut = new Map();
        for (const [vid, relMap] of chunkCollector.entries()) {
          const releases = [...relMap.entries()].map(([rid, set]) => ({ rid, steamIds: [...set] }));
          result.set(vid, releases);
          chunkOut.set(vid, releases);
          state.vnReleaseMap.set(vid, releases);
          state.deltaMap.v[vid] = { r: releases.map((x) => [x.rid, x.steamIds]), t: nowSec };
          dirty = true;
        }
        if (onChunkReady) await onChunkReady(chunkOut);
      }
    }

    if (dirty) await saveDeltaMap();
    return { map: result, rateLimited, apiCalls };
  }

  async function resolveReleaseSteamMappings(rids, forceFresh = false) {
    await loadDeltaMap();
    const idx = forceFresh ? null : state.staticIndex;
    const relLookup = idx ? getStaticRelLookup() : null;
    const result = new Map();
    const needApi = [];

    for (const rid of rids) {
      if (!forceFresh) {
        if (relLookup) {
          const hit = relLookup.get(rid);
          if (hit) { result.set(rid, hit); continue; }
          if (idx.max_rid > 0 && Number(rid) <= idx.max_rid) { result.set(rid, []); continue; }
        }
        const delta = readDeltaRel(rid);
        if (delta !== null) { result.set(rid, delta); continue; }
      }
      needApi.push(rid);
    }

    if (needApi.length === 0) return { map: result, rateLimited: false };

    let rateLimited = false;
    let dirty = false;

    for (const chunk of chunkArray(needApi, VNDB_REL_CHUNK)) {
      if (rateLimited) break;
      const idFilter = chunk.length === 1
        ? ['id', '=', `r${chunk[0]}`]
        : ['or', ...chunk.map((r) => ['id', '=', `r${r}`])];

      const res = await gmRequestJson('https://api.vndb.org/kana/release', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filters: ['and', ['extlink', '=', 'steam'], idFilter],
          fields: 'id, extlinks{name,id,url}',
          results: 100,
        }),
      });
      if (!res.ok) {
        if (res.kind === 'rate_limit') rateLimited = true;
        continue;
      }
      const found = new Map();
      for (const rel of (res.data?.results || [])) {
        const rid = String(rel.id || '').replace(/^r/, '');
        const sids = extractSteamIdsFromExtlinks(rel.extlinks);
        if (rid && sids.length > 0) found.set(rid, sids);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      for (const rid of chunk) {
        const sids = found.get(rid) || [];
        result.set(rid, sids);
        state.deltaMap.r[rid] = { a: sids, t: nowSec };
        dirty = true;
      }
    }

    if (dirty) await saveDeltaMap();
    return { map: result, rateLimited };
  }

  // ==========================================================================
  // 8. VNDB 自动标记 Obtained（持久化免复查）与原有标签分类（不改动分类逻辑）
  // ==========================================================================

  async function vndbAuthRequest(endpoint, opts = {}) {
    const token = state.settings.vndbApiToken?.trim();
    if (!token) return { ok: false, kind: 'auth', status: 0, error: '未配置 VNDB API Token' };
    return gmRequestJson(`https://api.vndb.org/kana${endpoint}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Token ${token}`,
        ...(opts.headers || {}),
      },
    });
  }

  async function fetchVndbUserId() {
    if (state.userId) return state.userId;
    const res = await vndbAuthRequest('/authinfo', { method: 'GET' });
    if (res.ok && res.data?.id) {
      state.userId = res.data.id;
      return state.userId;
    }
    return null;
  }

  async function fetchUserCustomLabels(forceFresh = false) {
    if (state.userLabels && !forceFresh) return state.userLabels;
    const uid = await fetchVndbUserId();
    if (!uid) return [];
    const res = await vndbAuthRequest(`/ulist_labels?user=${encodeURIComponent(uid)}`, { method: 'GET' });
    if (res.ok && Array.isArray(res.data?.labels)) {
      state.userLabels = res.data.labels
        .filter((l) => Number(l.id) >= 10)
        .sort((a, b) => a.id - b.id);
      return state.userLabels;
    }
    return [];
  }

  async function fetchUserListStatusBatch(vids, uid) {
    const out = new Map();
    if (!uid) return { map: out, ok: false, rateLimited: false };
    if (vids.length === 0) return { map: out, ok: true, rateLimited: false };

    for (const chunk of chunkArray(vids, 45)) {
      const flt = chunk.length === 1
        ? ['id', '=', `v${chunk[0]}`]
        : ['or', ...chunk.map((v) => ['id', '=', `v${v}`])];
      const res = await vndbAuthRequest('/ulist', {
        method: 'POST',
        body: JSON.stringify({
          user: uid,
          filters: flt,
          fields: 'id, labels.id, releases.id, releases.list_status',
          results: 100,
        }),
      });
      if (!res.ok) {
        return { map: out, ok: false, rateLimited: res.kind === 'rate_limit' };
      }
      for (const row of (res.data?.results || [])) {
        const vid = String(row.id || '').replace(/^v/, '');
        const labelIds = new Set((row.labels || []).map((l) => Number(l.id)));
        const relStatus = new Map();
        for (const r of (row.releases || [])) {
          const rid = String(r.id || '').replace(/^r/, '');
          if (rid && r.list_status != null) relStatus.set(rid, Number(r.list_status));
        }
        out.set(vid, { labelIds, relStatus });
      }
    }
    return { map: out, ok: true, rateLimited: false };
  }

  function needsStatusCheckForLabels() {
    const cfg = state.settings;
    return Boolean(
      cfg.vndbApiToken?.trim() && (
        (cfg.autoLabelLockedEnabled && cfg.autoLabelLockedId) ||
        (cfg.autoLabelDelistedEnabled && cfg.autoLabelDelistedId)
      )
    );
  }

  function computeDesiredLabels(items) {
    const cfg = state.settings;
    const wanted = [];
    if (!items || items.length === 0) return wanted;
    if (items.some((x) => x.status === 'error')) return wanted;

    if (cfg.autoLabelAllOwnedEnabled && cfg.autoLabelAllOwnedId) {
      const ownable = items.filter((x) => x.type === 'game' || x.type === 'dlc' || x.type === 'unknown');
      if (ownable.length > 0 && ownable.every((x) => state.ownedSet.has(Number(x.appid)))) {
        wanted.push(Number(cfg.autoLabelAllOwnedId));
      }
    }

    if (cfg.autoLabelLockedEnabled && cfg.autoLabelLockedId) {
      if (items.some((x) => !x.lazy && x.status === 'locked')) {
        wanted.push(Number(cfg.autoLabelLockedId));
      }
    }

    if (cfg.autoLabelDelistedEnabled && cfg.autoLabelDelistedId) {
      const relevant = items.filter((x) => x.type !== 'demo' && x.type !== 'music');
      if (relevant.length > 0 && relevant.every((x) => !x.lazy && x.status === 'delisted')) {
        wanted.push(Number(cfg.autoLabelDelistedId));
      }
    }

    return [...new Set(wanted.filter((n) => Number.isInteger(n) && n >= 10))];
  }

  async function runAutoSyncActions(vnSteamItemsMap, domReleases) {
    const cfg = state.settings;
    const wantMark = cfg.autoMarkObtained;
    const wantClassify = Boolean(
      (cfg.autoLabelAllOwnedEnabled && cfg.autoLabelAllOwnedId) ||
      (cfg.autoLabelLockedEnabled && cfg.autoLabelLockedId) ||
      (cfg.autoLabelDelistedEnabled && cfg.autoLabelDelistedId)
    );
    if (!wantMark && !wantClassify) return { marked: 0, classified: 0 };

    if (!cfg.vndbApiToken?.trim()) {
      if (wantMark && domReleases && domReleases.length > 0) {
        const marked = await autoMarkViaDom(domReleases);
        return { marked, classified: 0 };
      }
      return { marked: 0, classified: 0 };
    }

    const uid = await fetchVndbUserId();
    if (!uid) return { marked: 0, classified: 0, syncFailed: true };
    await loadConfirmedRids(uid);

    const candidateVns = new Set();
    const desiredLabelsByVn = new Map();
    const unconfirmedOwnedRidsByVn = new Map();

    for (const [vid, items] of vnSteamItemsMap.entries()) {
      if (wantClassify && !state.sessionPatchedVns.has(vid)) {
        const labels = computeDesiredLabels(items);
        if (labels.length > 0) {
          desiredLabelsByVn.set(vid, labels);
          candidateVns.add(vid);
        }
      }
      if (wantMark && state.ownedSet.size > 0) {
        const rels = state.vnReleaseMap.get(vid) || [];
        // 跳过本地已持久化确认过的 Release，避免重复发 POST /ulist
        const pendingRids = rels
          .filter((r) => !state.confirmedRids.has(r.rid) && r.steamIds.some((aid) => state.ownedSet.has(Number(aid))))
          .map((r) => r.rid);
        if (pendingRids.length > 0) {
          unconfirmedOwnedRidsByVn.set(vid, pendingRids);
          candidateVns.add(vid);
        }
      }
    }

    if (candidateVns.size === 0) return { marked: 0, classified: 0 };

    updatePill('syncing', `核对 VNDB 状态 (${candidateVns.size})...`);
    const { map: ulistMap, ok: ulistOk, rateLimited } = await fetchUserListStatusBatch([...candidateVns], uid);
    if (rateLimited) {
      state.rateLimited = true;
      return { marked: 0, classified: 0, rateLimited: true };
    }
    if (!ulistOk) {
      return { marked: 0, classified: 0, syncFailed: true };
    }

    let marked = 0;
    let classified = 0;
    let confirmedDirty = false;

    for (const [vid, rids] of unconfirmedOwnedRidsByVn.entries()) {
      const existing = ulistMap.get(vid);
      for (const rid of rids) {
        if (state.rateLimited || state.confirmedRids.has(rid)) continue;
        if (existing?.relStatus?.has(rid)) {
          // 已在 VNDB 上有状态（Obtained / Pending / Deleted 等），持久化记住，以后不再复查
          state.confirmedRids.add(rid);
          confirmedDirty = true;
          continue;
        }
        updatePill('syncing', `标记 Obtained r${rid}...`);
        const res = await vndbAuthRequest(`/rlist/r${rid}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 2 }),
        });
        if (res.kind === 'rate_limit') { state.rateLimited = true; break; }
        if (res.ok) {
          state.confirmedRids.add(rid);
          confirmedDirty = true;
          marked += 1;
        }
        await sleep(550);
      }
    }

    if (confirmedDirty) await persistConfirmedRids(uid);

    // labels_set 只追加缺失自定义标签，绝不包含虚拟标签 0/7
    for (const [vid, wantedLabels] of desiredLabelsByVn.entries()) {
      if (state.rateLimited || state.sessionPatchedVns.has(vid)) continue;
      const currentLabels = ulistMap.get(vid)?.labelIds || new Set();
      const missing = wantedLabels.filter((id) => !currentLabels.has(id));
      if (missing.length === 0) {
        state.sessionPatchedVns.add(vid);
        continue;
      }

      updatePill('syncing', `自动分类 v${vid}...`);
      const res = await vndbAuthRequest(`/ulist/v${vid}`, {
        method: 'PATCH',
        body: JSON.stringify({ labels_set: missing }),
      });
      if (res.kind === 'rate_limit') { state.rateLimited = true; break; }
      if (res.ok) {
        state.sessionPatchedVns.add(vid);
        classified += 1;
      }
      await sleep(550);
    }

    return { marked, classified, rateLimited: state.rateLimited };
  }

  async function autoMarkViaDom(domReleases) {
    const ridToWidget = new Map();
    document.querySelectorAll('article.vnreleases tr, .vnreleases tr, .releases tr').forEach((tr) => {
      const link = tr.querySelector('a[href^="/r"]');
      const widget = tr.querySelector('[id^="widget"]');
      const m = link?.getAttribute('href')?.match(/^\/r(\d+)/);
      if (m && widget && !ridToWidget.has(m[1])) ridToWidget.set(m[1], widget);
    });
    if (ridToWidget.size === 0) return 0;

    let marked = 0;
    for (const rel of domReleases) {
      if (state.confirmedRids.has(rel.rid)) continue;
      if (!rel.steamIds.some((aid) => state.ownedSet.has(Number(aid)))) continue;
      const widget = ridToWidget.get(rel.rid);
      if (!widget || !widget.textContent.trim().startsWith('--')) continue;
      const trigger = widget.querySelector('div');
      if (!trigger) continue;
      trigger.click();
      await sleep(120);
      const opt = [...document.querySelectorAll('ul a')].find(
        (a) => a.textContent.trim() === 'Obtained' && a.offsetParent !== null
      );
      if (opt) {
        opt.click();
        state.confirmedRids.add(rel.rid);
        marked += 1;
        await sleep(350);
      } else {
        document.body.click();
      }
    }
    return marked;
  }

  // ==========================================================================
  // 9. 页面 DOM 扫描
  // ==========================================================================

  function findMainHeading() {
    return (
      document.querySelector('main h1[lang]') ||
      document.querySelector('main article h1') ||
      document.querySelector('main h1') ||
      document.querySelector('article h1')
    );
  }

  function scanPageTargets() {
    const pathname = window.location.pathname;
    const root = document.querySelector('main') || document.body;
    const rDetailMatch = pathname.match(/^\/r(\d+)/);
    const vDetailMatch = pathname.match(/^\/v(\d+)/);

    if (rDetailMatch) {
      const appids = new Set();
      root.querySelectorAll('a[href*="store.steampowered.com/app/"]').forEach((a) => {
        const m = a.href.match(/store\.steampowered\.com\/app\/(\d+)/);
        if (m) appids.add(m[1]);
      });
      return {
        mode: 'release_detail',
        mainRid: rDetailMatch[1],
        mainHeading: findMainHeading(),
        mainSteamIds: [...appids],
        domReleases: [],
        vnLinks: new Map(),
        relLinks: new Map(),
      };
    }

    const domReleases = [];
    const handledRids = new Set();

    if (vDetailMatch) {
      const ridToSteam = new Map();
      root.querySelectorAll('article.vnreleases tr, .vnreleases tr, .releases tr').forEach((tr) => {
        const relLink = tr.querySelector('td.tc4 a[href^="/r"], a[href^="/r"]');
        if (!relLink) return;
        const rm = relLink.getAttribute('href')?.match(/^\/r(\d+)/);
        if (!rm) return;
        const rid = rm[1];
        const sids = [];
        tr.querySelectorAll('a[href*="store.steampowered.com/app/"]').forEach((a) => {
          const sm = a.href.match(/store\.steampowered\.com\/app\/(\d+)/);
          if (sm && !sids.includes(sm[1])) sids.push(sm[1]);
        });
        if (sids.length > 0) {
          const set = ridToSteam.get(rid) || new Set();
          sids.forEach((s) => set.add(s));
          ridToSteam.set(rid, set);
        }
      });

      root.querySelectorAll('article.vnreleases a[href^="/r"], .vnreleases a[href^="/r"], .releases a[href^="/r"]').forEach((a) => {
        const rm = a.getAttribute('href')?.match(/^\/r(\d+)(?:[?#]|$)/);
        if (!rm || !ridToSteam.has(rm[1])) return;
        handledRids.add(rm[1]);
        domReleases.push({ rid: rm[1], element: a, steamIds: [...ridToSteam.get(rm[1])] });
      });
    }

    const vnLinks = new Map();
    if (vDetailMatch) {
      const h1 = findMainHeading();
      if (h1) vnLinks.set(vDetailMatch[1], [{ el: h1, mode: 'append', isDetailMain: true }]);
    }

    root.querySelectorAll('a[href^="/v"]').forEach((a) => {
      if (a.querySelector('img') || a.textContent.trim().length === 0) return;
      if (a.closest('nav, header, footer, .vnreleases')) return;
      const m = a.getAttribute('href')?.match(/^\/v(\d+)(?:[?#]|$)/);
      if (!m) return;
      const vid = m[1];
      if (vDetailMatch && vid === vDetailMatch[1]) return;
      const list = vnLinks.get(vid) || [];
      if (!list.some((x) => x.el === a)) {
        list.push({ el: a, mode: 'after', isDetailMain: false });
        vnLinks.set(vid, list);
      }
    });

    const relLinks = new Map();
    root.querySelectorAll('a[href^="/r"]').forEach((a) => {
      if (a.querySelector('img') || a.textContent.trim().length === 0) return;
      if (a.closest('nav, header, footer, article.vnreleases, .vnreleases')) return;
      const m = a.getAttribute('href')?.match(/^\/r(\d+)(?:[?#]|$)/);
      if (!m || handledRids.has(m[1])) return;
      const list = relLinks.get(m[1]) || [];
      if (!list.includes(a)) {
        list.push(a);
        relLinks.set(m[1], list);
      }
    });

    return {
      mode: vDetailMatch ? 'vn_detail' : 'list',
      mainVid: vDetailMatch ? vDetailMatch[1] : null,
      domReleases,
      vnLinks,
      relLinks,
    };
  }

  // ==========================================================================
  // 10. 徽章排序、史低判定、渲染与按需懒加载悬停浮窗
  // ==========================================================================

  function scoreItem(item) {
    const typeRank = { game: 400, unknown: 350, dlc: 300, music: 250, demo: 200, other: 150 }[item.type] || 150;
    const delistPenalty = item.status === 'delisted' ? -250 : 0;
    const isOwned = state.ownedSet.has(Number(item.appid));
    const stRank = isOwned ? 60
      : item.status === 'released' ? 50
      : item.status === 'preorder' ? 45
      : item.status === 'bundle' ? 40
      : item.status === 'free' ? 30
      : item.status === 'soon' ? 20
      : item.status === 'locked' ? 10
      : 0;
    return typeRank + delistPenalty + stRank;
  }

  function getLowRecord(appid, region) {
    if (!state.settings.showPriceLows || !state.priceLows || !region.lowKey) return null;
    const rec = state.priceLows[String(appid)];
    const arr = rec?.[region.lowKey];
    if (!Array.isArray(arr) || arr.length < 3) return null;
    return { val: Number(arr[0]), pct: Number(arr[1] || 0), date: String(arr[2] || '') };
  }

  function isHistoricalLow(item, region) {
    if (!item || item.lazy || item.discount <= 0 || item.status !== 'released') return false;
    const low = getLowRecord(item.appid, region);
    if (!low || low.val <= 0) return false;
    const curVal = region.whole ? Math.round(item.final / 100) : item.final;
    return curVal <= low.val;
  }

  function buildBadgeModel(item, region) {
    const aidNum = Number(item.appid);
    const isOwned = state.ownedSet.has(aidNum);
    const isWish = !isOwned && state.wishlistSet.has(aidNum);
    const isLow = isHistoricalLow(item, region);

    const prefix = item.type === 'dlc' ? '[DLC] '
      : item.type === 'demo' ? '[Demo] '
      : item.type === 'music' ? '[OST] '
      : '';

    let text = '';
    let tone = 'regular';

    if (isOwned) {
      text = `${prefix}✓已拥有`;
      tone = 'owned';
    } else if (item.status === 'released' && item.final > 0) {
      const p = formatCents(item.final, region);
      text = item.discount > 0 ? `${prefix}-${item.discount}% ${p}` : `${prefix}${p}`;
      tone = item.discount > 0 ? (isLow ? 'low' : 'sale') : (item.type === 'dlc' ? 'dlc' : 'regular');
    } else if (item.status === 'preorder') {
      const p = formatCents(item.final, region);
      text = `${prefix}预购 ${p}`;
      tone = 'soon';
    } else if (item.status === 'bundle') {
      const p = formatCents(item.final, region);
      text = item.discount > 0 ? `${prefix}合集 -${item.discount}% ${p}` : `${prefix}合集 ${p}`;
      tone = item.discount > 0 ? 'sale' : 'muted';
    } else if (item.status === 'free') {
      text = `${prefix}免费`;
      tone = item.type === 'dlc' ? 'dlc' : 'free';
    } else if (item.status === 'soon') {
      text = `${prefix}即将推出`;
      tone = 'soon';
    } else if (item.status === 'locked') {
      const alt = state.settings.showAltPriceOnLock && item.altPriceText ? ` · ${item.altPriceText}` : '';
      text = `${prefix}🔒锁区${alt}`;
      tone = 'locked';
    } else if (item.status === 'delisted') {
      text = `${prefix}📦已下架`;
      tone = 'delisted';
    } else {
      text = `${prefix}⚠查价失败`;
      tone = 'error';
    }

    const useSteamDb = item.status === 'locked' || item.status === 'delisted';
    const href = useSteamDb
      ? `https://steamdb.info/app/${item.appid}/`
      : (item.status === 'bundle' && item.bundleId
        ? `https://store.steampowered.com/bundle/${item.bundleId}/`
        : `https://store.steampowered.com/app/${item.appid}/`);

    return { text, tone, isOwned, isWish, isLow, href };
  }

  function renderBadgesAt(el, items, mode = 'after', isListContext = false) {
    if (!el || !items || items.length === 0) return;

    const region = getRegion();
    let list = [...items];
    if (isListContext && state.settings.hideExtrasInList) {
      const mains = list.filter((x) => x.type === 'game' || x.type === 'dlc' || x.type === 'unknown');
      if (mains.length > 0) list = mains;
    }
    list.sort((a, b) => scoreItem(b) - scoreItem(a));

    let wrapper = mode === 'append'
      ? el.querySelector(':scope > .vs6-wrap')
      : (el.nextElementSibling?.classList?.contains('vs6-wrap') ? el.nextElementSibling : null);

    if (!wrapper) {
      wrapper = document.createElement('span');
      wrapper.className = 'vs6-wrap';
      if (mode === 'append') el.appendChild(wrapper);
      else el.after(wrapper);
    }

    wrapper.innerHTML = '';
    for (const item of list) {
      const model = buildBadgeModel(item, region);
      const a = document.createElement('a');
      a.className = `vs6-badge vs6-t-${model.tone}`;
      a.href = model.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.dataset.appid = item.appid;
      a.textContent = model.text;

      if (model.isLow && !model.isOwned) {
        const tag = document.createElement('span');
        tag.className = 'vs6-low-tag';
        tag.textContent = '史低';
        a.appendChild(tag);
      }
      if (model.isWish) {
        const wish = document.createElement('span');
        wish.className = 'vs6-wish-tag';
        wish.textContent = '♥';
        a.prepend(wish);
      }

      a.addEventListener('click', (e) => e.stopPropagation());
      a.addEventListener('mouseenter', () => showTooltip(a, item, region));
      a.addEventListener('mouseleave', hideTooltip);
      wrapper.appendChild(a);
    }
  }

  let tooltipEl = null;
  let activeTooltipAnchor = null;

  function renderTooltipContent(anchor, item, region) {
    if (!tooltipEl) return;
    const aidNum = Number(item.appid);
    const isOwned = state.ownedSet.has(aidNum);
    const isWish = !isOwned && state.wishlistSet.has(aidNum);
    const low = getLowRecord(item.appid, region);
    const lines = [];

    if (item.lazy) {
      lines.push(`<div class="vs6-tt-dim">正在按需读取商店详情...</div>`);
    } else if (item.status === 'released' || item.status === 'preorder' || item.status === 'bundle') {
      const curStr = formatCents(item.final, region);
      const origStr = item.discount > 0 ? ` <s class="vs6-tt-dim">${formatCents(item.orig, region)}</s>` : '';
      const label = item.status === 'bundle' ? '合集价' : (item.status === 'preorder' ? '预购价' : `${region.short}现价`);
      lines.push(`<div><span class="vs6-tt-k">${label}</span><b>${escapeHtml(curStr)}</b>${origStr}${item.discount > 0 ? ` <span class="vs6-tt-disc">-${item.discount}%</span>` : ''}</div>`);
      if (item.bundleName) {
        lines.push(`<div class="vs6-tt-dim">仅含于合集：${escapeHtml(item.bundleName)}</div>`);
      }
      if (item.discount > 0 && item.endTs > 0) {
        lines.push(`<div><span class="vs6-tt-k">特卖截止</span>${escapeHtml(formatEndDate(item.endTs))}</div>`);
      }
    } else if (item.status === 'locked') {
      lines.push(`<div><span class="vs6-tt-k">${region.short}状态</span>不可购买（锁区）</div>`);
      if (item.altPriceText) {
        lines.push(`<div><span class="vs6-tt-k">参考区价</span><b>${escapeHtml(item.altPriceText)}</b></div>`);
      }
    } else if (item.status === 'delisted') {
      lines.push(`<div><span class="vs6-tt-k">商店状态</span>多区复核均已下架</div>`);
    } else if (item.status === 'free') {
      lines.push(`<div><span class="vs6-tt-k">${region.short}状态</span>免费游玩</div>`);
    } else if (item.status === 'soon') {
      lines.push(`<div><span class="vs6-tt-k">发售状态</span>即将推出</div>`);
    }

    if (low && low.val > 0) {
      const lowStr = formatLowVal(low.val, region);
      const pctStr = low.pct > 0 ? ` (-${low.pct}%)` : '';
      const curUnit = region.whole ? Math.round((item.final || 0) / 100) : (item.final || 0);
      const isNewLow = !item.lazy && item.discount > 0 && item.status === 'released' && curUnit > 0 && curUnit < low.val;
      const lowLabel = isNewLow ? '新史低' : '史低参考';
      const lowDetail = isNewLow
        ? `低于上次记录 ${escapeHtml(lowStr)} <span class="vs6-tt-dim">(${escapeHtml(low.date)})</span>`
        : `${escapeHtml(lowStr)}${escapeHtml(pctStr)} <span class="vs6-tt-dim">${escapeHtml(low.date)}</span>`;
      lines.push(`<div><span class="vs6-tt-k">${lowLabel}</span>${lowDetail}</div>`);
    }

    const metaBits = [];
    if (item.revPct != null && item.revCnt > 0) {
      metaBits.push(`好评 ${item.revPct}% (${item.revCnt.toLocaleString('en-US')})`);
    }
    if (item.deck === 3) metaBits.push('Deck 已验证');
    else if (item.deck === 2) metaBits.push('Deck 可玩');
    if (item.mac) metaBits.push('macOS');
    if (metaBits.length > 0) {
      lines.push(`<div class="vs6-tt-meta">${escapeHtml(metaBits.join(' · '))}</div>`);
    }

    if (isOwned) lines.push(`<div class="vs6-tt-owned">✓ 已在 Steam 库中</div>`);
    else if (isWish) lines.push(`<div class="vs6-tt-wish">♥ 已在 Steam 愿望单中</div>`);

    const title = item.name || `Steam App ${item.appid}`;
    const dest = (item.status === 'locked' || item.status === 'delisted') ? '点击前往 SteamDB' : '点击前往 Steam 商店';
    tooltipEl.innerHTML = `
      <div class="vs6-tt-title">${escapeHtml(title)} <span class="vs6-tt-dim">#${escapeHtml(item.appid)}</span></div>
      <div class="vs6-tt-body">${lines.join('')}</div>
      <div class="vs6-tt-foot">${dest}</div>
    `;
    tooltipEl.style.display = 'block';

    const rect = anchor.getBoundingClientRect();
    const ttRect = tooltipEl.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top - ttRect.height - 8;
    if (top < 8) top = rect.bottom + 8;
    if (left + ttRect.width > window.innerWidth - 10) left = window.innerWidth - ttRect.width - 10;
    if (left < 10) left = 10;
    tooltipEl.style.left = `${left}px`;
    tooltipEl.style.top = `${top}px`;
  }

  function showTooltip(anchor, item, region) {
    if (!state.settings.showTooltip) return;
    if (!tooltipEl) {
      tooltipEl = document.createElement('div');
      tooltipEl.id = 'vs6-tooltip';
      document.body.appendChild(tooltipEl);
    }
    activeTooltipAnchor = anchor;

    // 优先使用已缓存的完整商店数据
    const liveKey = `${region.key}:${item.appid}`;
    const cachedFull = state.livePrices.get(liveKey);
    const displayItem = (cachedFull && !cachedFull.lazy) ? cachedFull : item;
    renderTooltipContent(anchor, displayItem, region);

    // 若该「已拥有」徽章走了免查价快路径，悬停时再按需懒加载单条详情
    if (displayItem.lazy) {
      let req = state.hoverFetching.get(liveKey);
      if (!req) {
        req = fetchSteamPricesLive([item.appid], region.key, false)
          .then((res) => res.map.get(item.appid) || null)
          .finally(() => state.hoverFetching.delete(liveKey));
        state.hoverFetching.set(liveKey, req);
      }
      req.then((fullItem) => {
        if (fullItem && activeTooltipAnchor === anchor && tooltipEl?.style.display === 'block') {
          renderTooltipContent(anchor, fullItem, region);
        }
      });
    }
  }

  function hideTooltip() {
    activeTooltipAnchor = null;
    if (tooltipEl) tooltipEl.style.display = 'none';
  }

  // ==========================================================================
  // 11. 轻量悬浮胶囊 UI + 单一紧凑设置弹窗
  // ==========================================================================

  let pillEl = null;
  let pillDotEl = null;
  let pillRegionBtn = null;
  let pillStatusEl = null;
  let regionMenuEl = null;
  let popoverEl = null;

  function injectStyles() {
    if (document.getElementById('vs6-styles')) return;
    const style = document.createElement('style');
    style.id = 'vs6-styles';
    style.textContent = `
      .vs6-wrap {
        display: inline-flex; align-items: center; gap: 4px; margin-left: 7px;
        vertical-align: middle; flex-wrap: wrap;
      }
      .vs6-badge {
        display: inline-flex; align-items: center; gap: 3px;
        padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600;
        line-height: 1.45; text-decoration: none !important; color: #f8fafc !important;
        white-space: nowrap; transition: transform .12s ease, filter .12s ease;
        box-shadow: 0 1px 2px rgba(15, 23, 42, .22);
      }
      .vs6-badge:hover { transform: translateY(-1px); filter: brightness(1.08); }
      .vs6-t-owned   { background: #2f6f3e; }
      .vs6-t-sale    { background: #1d4ed8; }
      .vs6-t-low     { background: #1e40af; box-shadow: 0 0 0 1px rgba(251, 191, 36, .65); }
      .vs6-t-regular { background: #475569; }
      .vs6-t-free    { background: #0f766e; }
      .vs6-t-dlc     { background: #6d28d9; }
      .vs6-t-soon    { background: #b45309; }
      .vs6-t-locked  { background: #52525b; }
      .vs6-t-delisted{ background: #581c87; opacity: .88; }
      .vs6-t-muted   { background: #4b5563; }
      .vs6-t-error   { background: #b91c1c; }
      .vs6-low-tag {
        background: #fbbf24; color: #0f172a; font-size: 9.5px; font-weight: 700;
        padding: 0 4px; border-radius: 999px; line-height: 1.35; margin-left: 2px;
      }
      .vs6-wish-tag { color: #fda4af; font-size: 10px; }

      #vs6-tooltip {
        display: none; position: fixed; z-index: 100020; max-width: 290px;
        background: rgba(15, 23, 42, .97); color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, .24); border-radius: 10px;
        padding: 10px 12px; font-size: 12px; line-height: 1.5; pointer-events: none;
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
        box-shadow: 0 10px 28px rgba(2, 6, 23, .45); backdrop-filter: blur(10px);
      }
      .vs6-tt-title { font-weight: 650; margin-bottom: 5px; color: #fff; }
      #vs6-tooltip b { color: #f8fafc !important; font-weight: 650; }
      .vs6-tt-body { display: flex; flex-direction: column; gap: 2px; }
      .vs6-tt-k { display: inline-block; width: 58px; color: #94a3b8; font-size: 11px; }
      .vs6-tt-disc { color: #60a5fa; font-weight: 700; }
      .vs6-tt-dim { color: #94a3b8; font-size: 11px; }
      .vs6-tt-meta { margin-top: 3px; color: #cbd5e1; font-size: 11px; }
      .vs6-tt-owned { margin-top: 3px; color: #4ade80; font-weight: 600; font-size: 11px; }
      .vs6-tt-wish { margin-top: 3px; color: #fda4af; font-weight: 600; font-size: 11px; }
      .vs6-tt-foot {
        margin-top: 6px; padding-top: 5px; border-top: 1px solid rgba(148, 163, 184, .18);
        font-size: 10.5px; color: #94a3b8;
      }

      #vs6-pill {
        position: fixed; right: 16px; bottom: 16px; z-index: 100000;
        display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 10px;
        background: rgba(15, 23, 42, .9); color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, .22); border-radius: 999px;
        font: 500 12px/1 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
        box-shadow: 0 6px 20px rgba(2, 6, 23, .35); backdrop-filter: blur(10px);
        opacity: .78; transition: opacity .16s ease, box-shadow .16s ease;
      }
      #vs6-pill:hover, #vs6-pill.vs6-active { opacity: 1; box-shadow: 0 8px 26px rgba(2, 6, 23, .48); }
      .vs6-dot { width: 7px; height: 7px; border-radius: 50%; background: #22c55e; flex-shrink: 0; }
      .vs6-dot.loading { background: #38bdf8; animation: vs6-pulse 1s ease-in-out infinite; }
      .vs6-dot.syncing { background: #a855f7; animation: vs6-pulse 1s ease-in-out infinite; }
      .vs6-dot.error   { background: #ef4444; }
      @keyframes vs6-pulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }

      .vs6-pill-btn {
        background: rgba(255, 255, 255, .08); color: #f8fafc; border: 0; border-radius: 999px;
        padding: 4px 8px; font-size: 11.5px; cursor: pointer; line-height: 1.1;
        transition: background .14s ease;
      }
      .vs6-pill-btn:hover { background: rgba(255, 255, 255, .18); }
      .vs6-pill-icon { width: 24px; height: 24px; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
      .vs6-pill-status { color: #cbd5e1; max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

      .vs6-pop {
        position: fixed; right: 16px; bottom: 58px; z-index: 100010;
        background: rgba(15, 23, 42, .97); color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, .25); border-radius: 12px;
        box-shadow: 0 14px 36px rgba(2, 6, 23, .52); backdrop-filter: blur(14px);
        font: 12px/1.45 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
      }
      #vs6-region-menu { width: 260px; padding: 10px; }
      .vs6-reg-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; margin-bottom: 8px; }
      .vs6-reg-chip {
        background: rgba(255, 255, 255, .07); color: #e2e8f0; border: 1px solid transparent;
        border-radius: 6px; padding: 5px 2px; font-size: 11px; cursor: pointer; text-align: center;
      }
      .vs6-reg-chip:hover { background: rgba(255, 255, 255, .15); }
      .vs6-reg-chip.active { background: #2563eb; color: #fff; border-color: #60a5fa; }

      #vs6-popover { width: 325px; padding: 12px; }
      .vs6-pop-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
      .vs6-tabs { display: flex; gap: 4px; background: rgba(255, 255, 255, .06); padding: 3px; border-radius: 8px; }
      .vs6-tab {
        background: transparent; color: #94a3b8; border: 0; border-radius: 6px;
        padding: 4px 10px; font-size: 11.5px; cursor: pointer;
      }
      .vs6-tab.active { background: #2563eb; color: #fff; }
      .vs6-close {
        background: transparent; border: 0; color: #94a3b8; font-size: 14px; cursor: pointer; padding: 2px 6px;
      }
      .vs6-close:hover { color: #fff; }

      .vs6-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 0; }
      .vs6-row + .vs6-row { border-top: 1px solid rgba(148, 163, 184, .12); }
      .vs6-row-col { padding: 7px 0; border-top: 1px solid rgba(148, 163, 184, .12); }
      .vs6-hint { color: #94a3b8; font-size: 10.5px; margin-top: 2px; }
      .vs6-input, .vs6-select {
        width: 100%; background: rgba(2, 6, 23, .55); color: #f8fafc;
        border: 1px solid rgba(148, 163, 184, .28); border-radius: 6px;
        padding: 5px 8px; font-size: 11.5px; box-sizing: border-box;
      }
      .vs6-act-btn {
        width: 100%; background: rgba(255, 255, 255, .08); color: #e2e8f0;
        border: 1px solid rgba(148, 163, 184, .2); border-radius: 7px;
        padding: 6px 10px; font-size: 11.5px; cursor: pointer; margin-top: 6px;
      }
      .vs6-act-btn:hover { background: rgba(255, 255, 255, .15); }
      .vs6-act-btn.danger { color: #fca5a5; border-color: rgba(239, 68, 68, .35); }
      .vs6-stat-box {
        display: grid; grid-template-columns: 1fr 1fr; gap: 6px;
        background: rgba(2, 6, 23, .45); border-radius: 8px; padding: 8px;
        font-size: 11px; color: #cbd5e1; margin-bottom: 6px;
      }
    `;
    document.head.appendChild(style);
  }

  function initPill() {
    if (pillEl) return;
    injectStyles();

    pillEl = document.createElement('div');
    pillEl.id = 'vs6-pill';

    pillDotEl = document.createElement('span');
    pillDotEl.className = 'vs6-dot';

    pillRegionBtn = document.createElement('button');
    pillRegionBtn.type = 'button';
    pillRegionBtn.className = 'vs6-pill-btn';
    pillRegionBtn.title = '切换 Steam 商店地区（实时刷新价格）';
    pillRegionBtn.onclick = toggleRegionMenu;

    pillStatusEl = document.createElement('span');
    pillStatusEl.className = 'vs6-pill-status';
    pillStatusEl.textContent = '就绪';

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'vs6-pill-btn vs6-pill-icon';
    refreshBtn.textContent = '↻';
    refreshBtn.title = '强制刷新本页实时价格与库存';
    refreshBtn.onclick = () => runPagePipeline({ forcePrices: true, forceOwned: true, rescanDom: true });

    const cfgBtn = document.createElement('button');
    cfgBtn.type = 'button';
    cfgBtn.className = 'vs6-pill-btn vs6-pill-icon';
    cfgBtn.textContent = '⚙';
    cfgBtn.title = '设置与自动同步';
    cfgBtn.onclick = toggleSettingsPopover;

    pillEl.append(pillDotEl, pillRegionBtn, pillStatusEl, refreshBtn, cfgBtn);
    document.body.appendChild(pillEl);
    syncPillRegionLabel();

    document.addEventListener('click', (e) => {
      if (state.regionMenuOpen && regionMenuEl && !regionMenuEl.contains(e.target) && !pillEl.contains(e.target)) {
        closePopups();
      }
      if (state.popoverOpen && popoverEl && !popoverEl.contains(e.target) && !pillEl.contains(e.target)) {
        closePopups();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && (state.regionMenuOpen || state.popoverOpen)) closePopups();
    });
  }

  function syncPillRegionLabel() {
    if (!pillRegionBtn) return;
    const reg = getRegion();
    pillRegionBtn.textContent = `${reg.short} ${reg.sym} ▾`;
  }

  function updatePill(mode, text, titleHint = '') {
    if (!pillEl) initPill();
    state.uiState = mode;
    pillDotEl.className = `vs6-dot${mode === 'idle' ? '' : ` ${mode}`}`;
    pillEl.classList.toggle('vs6-active', mode !== 'idle' || state.popoverOpen || state.regionMenuOpen);
    if (text != null) pillStatusEl.textContent = text;
    if (titleHint) pillStatusEl.title = titleHint;
  }

  function closePopups() {
    if (regionMenuEl) { regionMenuEl.remove(); regionMenuEl = null; }
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    state.regionMenuOpen = false;
    state.popoverOpen = false;
    if (pillEl) pillEl.classList.toggle('vs6-active', state.uiState !== 'idle');
  }

  function switchRegion(newKey) {
    if (!REGION_MAP.has(newKey) || newKey === state.settings.region) {
      closePopups();
      return;
    }
    state.settings.region = newKey;
    saveSettings();
    syncPillRegionLabel();
    closePopups();
    runPagePipeline({ forcePrices: false, forceOwned: false });
  }

  function toggleRegionMenu() {
    if (state.regionMenuOpen) { closePopups(); return; }
    closePopups();
    state.regionMenuOpen = true;
    pillEl.classList.add('vs6-active');

    regionMenuEl = document.createElement('div');
    regionMenuEl.id = 'vs6-region-menu';
    regionMenuEl.className = 'vs6-pop';

    const grid = document.createElement('div');
    grid.className = 'vs6-reg-grid';
    for (const r of REGIONS.filter((x) => x.quick)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vs6-reg-chip${r.key === state.settings.region ? ' active' : ''}`;
      btn.textContent = r.short;
      btn.onclick = () => switchRegion(r.key);
      grid.appendChild(btn);
    }

    const sel = document.createElement('select');
    sel.className = 'vs6-select';
    for (const r of REGIONS) {
      const opt = document.createElement('option');
      opt.value = r.key;
      opt.textContent = `${r.name} (${r.cur} ${r.sym})`;
      if (r.key === state.settings.region) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.onchange = () => switchRegion(sel.value);

    regionMenuEl.append(grid, sel);
    document.body.appendChild(regionMenuEl);
  }

  function toggleSettingsPopover() {
    if (state.popoverOpen) { closePopups(); return; }
    closePopups();
    state.popoverOpen = true;
    pillEl.classList.add('vs6-active');
    renderSettingsPopover();
  }

  function renderSettingsPopover() {
    if (popoverEl) popoverEl.remove();
    popoverEl = document.createElement('div');
    popoverEl.id = 'vs6-popover';
    popoverEl.className = 'vs6-pop';

    const head = document.createElement('div');
    head.className = 'vs6-pop-head';
    const tabs = document.createElement('div');
    tabs.className = 'vs6-tabs';
    for (const [id, label] of [['display', '显示'], ['sync', '自动同步'], ['cache', '数据']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `vs6-tab${state.activeTab === id ? ' active' : ''}`;
      b.textContent = label;
      b.onclick = () => { state.activeTab = id; renderSettingsPopover(); };
      tabs.appendChild(b);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'vs6-close';
    closeBtn.textContent = '✕';
    closeBtn.onclick = closePopups;
    head.append(tabs, closeBtn);
    popoverEl.appendChild(head);

    const body = document.createElement('div');
    if (state.activeTab === 'display') buildDisplayTab(body);
    else if (state.activeTab === 'sync') buildSyncTab(body);
    else buildCacheTab(body);
    popoverEl.appendChild(body);
    document.body.appendChild(popoverEl);
  }

  function createCheckboxRow(label, hint, checked, onChange) {
    const row = document.createElement('label');
    row.className = 'vs6-row';
    row.style.cursor = 'pointer';
    row.innerHTML = `<div><div>${escapeHtml(label)}</div>${hint ? `<div class="vs6-hint">${escapeHtml(hint)}</div>` : ''}</div>`;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.onchange = () => onChange(cb.checked);
    row.appendChild(cb);
    return row;
  }

  function buildDisplayTab(container) {
    const s = state.settings;
    container.append(
      createCheckboxRow('显示史低标记', '复用 game-archive 每日更新的 CN/HK/JP/US 史低库', s.showPriceLows, (v) => {
        s.showPriceLows = v;
        saveSettings();
        if (v) loadPriceLows().then(() => rerenderFromMemory());
        else rerenderFromMemory();
      }),
      createCheckboxRow('锁区时附带参考区价', '当前区锁区时直接显示 US/HK/JP 现价', s.showAltPriceOnLock, (v) => {
        s.showAltPriceOnLock = v;
        saveSettings();
        rerenderFromMemory();
      }),
      createCheckboxRow('列表页隐藏 Demo 与原声带', '有本体或 DLC 时仅显示主要商品，保持页面清爽', s.hideExtrasInList, (v) => {
        s.hideExtrasInList = v;
        saveSettings();
        rerenderFromMemory();
      }),
      createCheckboxRow('悬停详情浮窗', '显示好评率、Steam Deck、特卖截止时间与史低日期', s.showTooltip, (v) => {
        s.showTooltip = v;
        saveSettings();
      })
    );
  }

  function buildSyncTab(container) {
    const s = state.settings;
    const tokenBlock = document.createElement('div');
    tokenBlock.className = 'vs6-row-col';
    tokenBlock.style.borderTop = 'none';
    tokenBlock.innerHTML = `
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
        <span>VNDB API Token（listwrite，私密列表建议兼选 listread）</span>
        <a href="https://vndb.org/u/tokens" target="_blank" style="color:#60a5fa;">获取 ↗</a>
      </div>
    `;
    const tokInput = document.createElement('input');
    tokInput.className = 'vs6-input';
    tokInput.type = 'password';
    tokInput.placeholder = '粘贴 Token（双击可明文查看）';
    tokInput.value = s.vndbApiToken || '';
    tokInput.ondblclick = () => { tokInput.type = tokInput.type === 'password' ? 'text' : 'password'; };
    tokInput.onchange = () => {
      s.vndbApiToken = tokInput.value.trim();
      state.userId = null;
      state.userLabels = null;
      state.confirmedRidsUser = null;
      saveSettings();
      populateLabelSelects(labelSelects, true);
    };
    tokenBlock.appendChild(tokInput);
    container.appendChild(tokenBlock);

    container.appendChild(
      createCheckboxRow('自动标记已拥有为 Obtained', '已确认条目跨页永久记忆，只补写新购缺失条目', s.autoMarkObtained, (v) => {
        s.autoMarkObtained = v;
        saveSettings();
      })
    );

    const rules = [
      ['全部拥有', 'autoLabelAllOwnedEnabled', 'autoLabelAllOwnedId'],
      ['存在锁区', 'autoLabelLockedEnabled', 'autoLabelLockedId'],
      ['全部下架', 'autoLabelDelistedEnabled', 'autoLabelDelistedId'],
    ];
    const labelSelects = [];
    for (const [title, enKey, idKey] of rules) {
      const box = document.createElement('div');
      box.className = 'vs6-row-col';
      const top = createCheckboxRow(`自动分类：${title}`, '', s[enKey], (v) => {
        s[enKey] = v;
        saveSettings();
      });
      top.style.padding = '0 0 5px 0';
      const sel = document.createElement('select');
      sel.className = 'vs6-select';
      sel.innerHTML = `<option value="">-- 读取自定义 Label 中... --</option>`;
      sel.onchange = () => { s[idKey] = sel.value; saveSettings(); };
      labelSelects.push({ sel, idKey });
      box.append(top, sel);
      container.appendChild(box);
    }
    populateLabelSelects(labelSelects, false);
  }

  async function populateLabelSelects(entries, forceFresh) {
    const labels = state.settings.vndbApiToken ? await fetchUserCustomLabels(forceFresh) : [];
    for (const { sel, idKey } of entries) {
      const cur = String(state.settings[idKey] || '');
      sel.innerHTML = '';
      const def = document.createElement('option');
      def.value = '';
      def.textContent = !state.settings.vndbApiToken
        ? '-- 请先配置 API Token --'
        : (labels.length ? '-- 选择自定义 Label --' : '-- 未发现自定义 Label (ID≥10) --');
      sel.appendChild(def);

      for (const l of labels) {
        const o = document.createElement('option');
        o.value = String(l.id);
        o.textContent = `${l.label} (#${l.id})`;
        if (cur === String(l.id)) o.selected = true;
        sel.appendChild(o);
      }
      if (cur && !labels.some((l) => String(l.id) === cur)) {
        const o = document.createElement('option');
        o.value = cur;
        o.textContent = `Label #${cur}`;
        o.selected = true;
        sel.appendChild(o);
      }
    }
  }

  function buildCacheTab(container) {
    const idxVns = state.staticIndex?.vn ? Object.keys(state.staticIndex.vn).length : 0;
    const lowsCnt = state.priceLows ? Object.keys(state.priceLows).length : 0;
    const ownedText = state.steamLoggedIn === false ? '未登录' : `${state.ownedSet.size.toLocaleString('en-US')}`;
    const legacyKeys = GM_listValues().filter((k) => k.startsWith('vndb_steam_v26_'));

    const stats = document.createElement('div');
    stats.className = 'vs6-stat-box';
    stats.innerHTML = `
      <div>全站索引：${idxVns ? `${idxVns.toLocaleString('en-US')} 部` : '降级 API'}</div>
      <div>已确认标：${state.confirmedRids.size} 条</div>
      <div>Steam 库：${ownedText}</div>
      <div>愿望单：${state.wishlistSet.size}</div>
      <div>史低库：${lowsCnt ? `${lowsCnt.toLocaleString('en-US')} 款` : '未加载'}</div>
      <div>版本：v${SCRIPT_VERSION}</div>
    `;
    container.appendChild(stats);

    const mkBtn = (text, fn, cls = '') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `vs6-act-btn${cls ? ` ${cls}` : ''}`;
      b.textContent = text;
      b.onclick = fn;
      return b;
    };

    container.append(
      mkBtn('↻ 立即刷新本页实时价格与库存', () => {
        closePopups();
        runPagePipeline({ forcePrices: true, forceOwned: true, rescanDom: true });
      }),
      mkBtn('刷新全站 VN 索引与史低库', async () => {
        closePopups();
        updatePill('loading', '更新全站索引与史低库...');
        await Promise.all([loadVndbStaticIndex(true), loadPriceLows(true)]);
        runPagePipeline({ forcePrices: false, rescanDom: true });
      }),
      mkBtn('重扫本页 VN 映射（跳过静态索引）', async () => {
        state.deltaMap = { v: {}, r: {} };
        await idbDelete('vn_map_delta');
        closePopups();
        runPagePipeline({ forceMap: true, forcePrices: true, rescanDom: true });
      }),
      mkBtn('重扫 Obtained 同步状态记录', async () => {
        state.confirmedRids.clear();
        if (state.userId) await idbDelete(`rlist_done_${state.userId}`);
        closePopups();
        runPagePipeline({ forcePrices: false });
      })
    );

    if (legacyKeys.length > 0) {
      container.appendChild(
        mkBtn(`清理旧版 v5 遗留缓存 (${legacyKeys.length} 条)`, () => {
          legacyKeys.forEach((k) => GM_deleteValue(k));
          ['vndb_steam_marked_releases', 'vndb_steam_processed_vns', 'vndb_steam_classified_vns'].forEach((k) => {
            try { localStorage.removeItem(k); } catch (_) {}
          });
          renderSettingsPopover();
        }, 'danger')
      );
    }
  }

  // ==========================================================================
  // 12. 主流程编排（0ms 全站静态索引 + 0ms 秒显已拥有 + 仅查未拥有实时价）
  // ==========================================================================

  let lastResolvedRender = null;

  function rerenderFromMemory() {
    if (!lastResolvedRender) return;
    const { targets, vnItemsMap, relItemsMap, mainRelItems } = lastResolvedRender;
    const isList = targets.mode === 'list';

    if (targets.mode === 'release_detail' && targets.mainHeading && mainRelItems?.length) {
      renderBadgesAt(targets.mainHeading, mainRelItems, 'append', false);
      return;
    }

    for (const dr of targets.domReleases) {
      const items = relItemsMap.get(dr.rid);
      if (items?.length) renderBadgesAt(dr.element, items, 'after', false);
    }
    for (const [vid, entries] of targets.vnLinks.entries()) {
      const items = vnItemsMap.get(vid);
      if (!items?.length) continue;
      for (const { el, mode, isDetailMain } of entries) {
        renderBadgesAt(el, items, mode, isList || !isDetailMain);
      }
    }
    for (const [rid, els] of targets.relLinks.entries()) {
      const items = relItemsMap.get(rid);
      if (!items?.length) continue;
      for (const el of els) renderBadgesAt(el, items, 'after', true);
    }
  }

  async function runPagePipeline({ forceMap = false, forcePrices = false, forceOwned = false, rescanDom = false } = {}) {
    const tStart = performance.now();
    const token = ++state.runToken;
    state.rateLimited = false;
    initPill();

    if (!state.pageTargets || rescanDom) state.pageTargets = scanPageTargets();
    const targets = state.pageTargets;

    const hasAnything = targets.mode === 'release_detail'
      ? targets.mainSteamIds.length > 0
      : (targets.domReleases.length > 0 || targets.vnLinks.size > 0 || targets.relLinks.size > 0);

    if (!hasAnything) {
      updatePill('idle', '本页无目标条目');
      return;
    }

    if (forcePrices) await clearRegionPriceCache(state.settings.region);
    updatePill('loading', '读取索引与库存...');

    // 1. 真正并行秒读 IndexedDB：全站静态索引 + 4万二进制库存 + 当前区短缓存 + 增量表
    const bgOwnedCallback = () => {
      if (token === state.runToken) rerenderFromMemory();
    };
    const regionKey = state.settings.region;
    await Promise.all([
      forceMap ? Promise.resolve(null) : loadVndbStaticIndex(false),
      loadSteamUserData(forceOwned, bgOwnedCallback),
      hydrateRegionPriceCache(regionKey),
      loadDeltaMap(),
    ]);
    if (token !== state.runToken) return;
    // 史低库不阻塞 0ms 已拥有首屏，后台并行读取
    const lowsPromise = state.settings.showPriceLows ? loadPriceLows(false) : Promise.resolve(null);

    try {
      const allAppIds = new Set();
      const vnAppIdsMap = new Map();
      const relAppIdsMap = new Map();
      const steamPriceMap = new Map();
      let anySteamRateLimited = false;
      let anySteamPartialErr = false;
      let vndbApiCalls = 0;
      const isList = targets.mode === 'list';

      // 优先渲染任何已拥有项（0ms 秒出 ✓已拥有，完全不等待未拥有实时查价）
      const paintSubsetImmediate = (subVnMap) => {
        for (const [vid, aset] of subVnMap.entries()) {
          const arr = [];
          for (const a of aset) {
            const cached = steamPriceMap.get(a) || state.livePrices.get(`${regionKey}:${a}`);
            if (cached && cached.type !== 'other') {
              arr.push(cached);
            } else if (state.ownedSet.has(Number(a))) {
              const stub = buildFastOwnedStub(a, regionKey);
              steamPriceMap.set(a, stub);
              arr.push(stub);
            }
          }
          if (arr.length === 0) continue;
          for (const { el, mode, isDetailMain } of (targets.vnLinks.get(vid) || [])) {
            renderBadgesAt(el, arr, mode, isList || !isDetailMain);
          }
        }
      };

      if (targets.mode === 'release_detail') {
        targets.mainSteamIds.forEach((a) => allAppIds.add(a));
      } else {
        if (targets.domReleases.length > 0) {
          const mainReleases = [];
          const seenRid = new Set();
          for (const dr of targets.domReleases) {
            dr.steamIds.forEach((a) => allAppIds.add(a));
            relAppIdsMap.set(dr.rid, new Set(dr.steamIds));
            if (!seenRid.has(dr.rid)) {
              seenRid.add(dr.rid);
              mainReleases.push({ rid: dr.rid, steamIds: dr.steamIds });
            }
          }
          if (targets.mainVid) {
            state.vnReleaseMap.set(targets.mainVid, mainReleases);
            vnAppIdsMap.set(targets.mainVid, new Set(mainReleases.flatMap((r) => r.steamIds)));
          }
        }

        const needVids = [...targets.vnLinks.keys()].filter(
          (vid) => !(targets.mainVid && vid === targets.mainVid && targets.domReleases.length > 0)
        );
        const needRids = [...targets.relLinks.keys()];

        const [vnRes, relRes] = await Promise.all([
          needVids.length
            ? resolveVnSteamMappings(
                needVids,
                forceMap,
                (cur, tot) => {
                  if (token === state.runToken) updatePill('loading', `查 VNDB 映射 ${cur}/${tot}...`);
                },
                (chunkMap) => {
                  const subVn = new Map();
                  for (const [vid, rels] of chunkMap.entries()) {
                    const s = new Set(rels.flatMap((r) => r.steamIds));
                    if (s.size > 0) subVn.set(vid, s);
                  }
                  if (subVn.size > 0) paintSubsetImmediate(subVn);
                }
              )
            : Promise.resolve({ map: new Map(), rateLimited: false, apiCalls: 0 }),
          needRids.length ? resolveReleaseSteamMappings(needRids, forceMap) : Promise.resolve({ map: new Map(), rateLimited: false }),
        ]);
        if (token !== state.runToken) return;
        vndbApiCalls = vnRes.apiCalls || 0;
        if (vnRes.rateLimited || relRes.rateLimited) state.rateLimited = true;

        for (const [vid, releases] of vnRes.map.entries()) {
          const s = new Set(releases.flatMap((r) => r.steamIds));
          if (s.size > 0) {
            vnAppIdsMap.set(vid, s);
            s.forEach((a) => allAppIds.add(a));
          }
        }
        for (const [rid, sids] of relRes.map.entries()) {
          if (sids.length > 0) {
            relAppIdsMap.set(rid, new Set(sids));
            sids.forEach((a) => allAppIds.add(a));
          }
        }
      }

      if (allAppIds.size === 0) {
        updatePill(state.rateLimited ? 'error' : 'idle', state.rateLimited ? 'VNDB 限流 (429)' : '无 Steam 发行');
        return;
      }

      // 2. 分流：已拥有直接用 0ms 快路径存根，仅对「未拥有」商品发起实时 Steam 批量查价！
      await hydrateRegionPriceCache(regionKey);
      const unownedToFetch = [];
      const ownedForBgLabel = [];
      const needBgStatus = needsStatusCheckForLabels();
      const now = Date.now();

      for (const aid of allAppIds) {
        const cached = !forcePrices ? state.livePrices.get(`${regionKey}:${aid}`) : null;
        if (cached && isFreshPrice(cached, now)) {
          steamPriceMap.set(aid, cached);
          continue;
        }
        if (state.ownedSet.has(Number(aid))) {
          steamPriceMap.set(aid, buildFastOwnedStub(aid, regionKey));
          if (needBgStatus) ownedForBgLabel.push(aid);
        } else {
          unownedToFetch.push(aid);
        }
      }

      const buildRenderSnapshot = () => {
        const collectItems = (aidSet) => {
          const arr = [];
          for (const aid of aidSet) {
            const item = steamPriceMap.get(aid);
            if (item && item.type !== 'other') arr.push(item);
          }
          return arr;
        };
        const vnItemsMap = new Map();
        for (const [vid, aset] of vnAppIdsMap.entries()) {
          const arr = collectItems(aset);
          if (arr.length > 0) vnItemsMap.set(vid, arr);
        }
        const relItemsMap = new Map();
        for (const [rid, aset] of relAppIdsMap.entries()) {
          const arr = collectItems(aset);
          if (arr.length > 0) relItemsMap.set(rid, arr);
        }
        const mainRelItems = targets.mode === 'release_detail' ? collectItems(targets.mainSteamIds) : [];
        return { targets, vnItemsMap, relItemsMap, mainRelItems };
      };

      // 若页面已有大量已拥有或已缓存条目，立刻首屏渲染（0ms 即可看到全部 ✓已拥有）
      lastResolvedRender = buildRenderSnapshot();
      rerenderFromMemory();

      if (unownedToFetch.length > 0) {
        updatePill('loading', `实时查价 (${unownedToFetch.length} 款未购)...`);
        const sr = await fetchSteamPricesLive(unownedToFetch, regionKey, forcePrices, (done, tot) => {
          if (token === state.runToken) updatePill('loading', `实时查价 ${done}/${tot}...`);
        });
        if (token !== state.runToken) return;
        if (sr.rateLimited) anySteamRateLimited = true;
        if (sr.partialError) anySteamPartialErr = true;
        for (const [k, v] of sr.map.entries()) steamPriceMap.set(k, v);
      }

      // 短等史低库（本地 IndexedDB 只需 ~5ms，首次联网最多等 400ms 后不阻塞主渲染）
      const lowsReady = await Promise.race([lowsPromise.then(() => true), sleep(400).then(() => false)]);
      if (token !== state.runToken) return;

      lastResolvedRender = buildRenderSnapshot();
      rerenderFromMemory();
      state.lastElapsedMs = Math.round(performance.now() - tStart);

      const steamRes = { map: steamPriceMap, rateLimited: anySteamRateLimited, partialError: anySteamPartialErr };

      if (!lowsReady) {
        lowsPromise.then(() => {
          if (token === state.runToken) rerenderFromMemory();
        });
      }

      // 如开启了锁区/下架自动打标签，则在后台补查已拥有商品的状态，绝不拖慢主界面
      if (ownedForBgLabel.length > 0) {
        const bgSr = await fetchSteamPricesLive(ownedForBgLabel, regionKey, false);
        if (token !== state.runToken) return;
        for (const [k, v] of bgSr.map.entries()) steamPriceMap.set(k, v);
        lastResolvedRender = buildRenderSnapshot();
      }

      const syncRes = targets.mode !== 'release_detail'
        ? await runAutoSyncActions(lastResolvedRender.vnItemsMap, targets.domReleases)
        : { marked: 0, classified: 0 };
      if (token !== state.runToken) return;

      finishStatusSummary(allAppIds.size, unownedToFetch.length, vndbApiCalls, steamRes, syncRes);
    } catch (err) {
      if (token === state.runToken) {
        console.error('[VNDB Steam v6.1]', err);
        updatePill('error', '运行异常，点击 ↻ 重试');
      }
    }
  }

  function finishStatusSummary(appCount, unownedFetched, vndbApiCalls, steamRes, syncRes) {
    const ownedShown = new Set(
      [...document.querySelectorAll('.vs6-t-owned')].map((el) => el.dataset.appid).filter(Boolean)
    ).size;
    const parts = [`${appCount} 款`];
    if (ownedShown > 0) parts.push(`已拥有 ${ownedShown}`);
    if (syncRes?.marked > 0) parts.push(`标 ${syncRes.marked}`);
    if (syncRes?.classified > 0) parts.push(`分 ${syncRes.classified}`);

    const idxDesc = state.staticIndex ? `全站静态索引 (VNDB 请求 ${vndbApiCalls} 次)` : `VNDB API 模式 (${vndbApiCalls} 次)`;
    const hint = `${idxDesc} · 实查未购 ${unownedFetched} 款 · 耗时 ${(state.lastElapsedMs / 1000).toFixed(2)}s`;

    if (steamRes.rateLimited || state.rateLimited || syncRes?.rateLimited) {
      updatePill('error', `触发限流 · ${parts.join(' · ')}`, hint);
    } else if (syncRes?.syncFailed) {
      updatePill('error', `同步读取失败 · ${parts.join(' · ')}`, hint);
    } else if (steamRes.partialError) {
      updatePill('error', `部分失败 · ${parts.join(' · ')}`, hint);
    } else {
      updatePill('idle', parts.join(' · '), hint);
    }
  }

  function watchDynamicContent() {
    const main = document.querySelector('main');
    if (!main || typeof MutationObserver === 'undefined') return;
    let debounceTimer = null;
    const observer = new MutationObserver((mutations) => {
      let hasNewLink = false;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.classList?.contains('vs6-wrap') || node.id?.startsWith('vs6-')) continue;
          if (node.matches?.('a[href^="/v"], a[href^="/r"]') || node.querySelector?.('a[href^="/v"], a[href^="/r"]')) {
            hasNewLink = true;
            break;
          }
        }
        if (hasNewLink) break;
      }
      if (!hasNewLink) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (state.uiState === 'idle') runPagePipeline({ rescanDom: true });
      }, 500);
    });
    observer.observe(main, { childList: true, subtree: true });
  }

  runPagePipeline();
  watchDynamicContent();
})();
