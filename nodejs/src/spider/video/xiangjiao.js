import { getXiangjiao, playXiangjiao } from '../../settings/xiangjiao-credentials.js';
import { allowedBaselineMetadata } from './content-filter.js';
import { registerHlsProxy } from './hls-proxy.js';

const SITE = 'https://xiangjiaoai.ai';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cursorCache = new Map();
const CURSOR_TTL = 15 * 60 * 1000;
const MAX_CURSORS = 200;

function getCursor(key) {
    const entry = cursorCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
        cursorCache.delete(key);
        return undefined;
    }
    return entry.value;
}

function setCursor(key, value) {
    const now = Date.now();
    for (const [k, entry] of cursorCache) {
        if (entry.expiresAt <= now) cursorCache.delete(k);
    }
    if (cursorCache.size >= MAX_CURSORS) cursorCache.delete(cursorCache.keys().next().value);
    cursorCache.set(key, { value, expiresAt: now + CURSOR_TTL });
}
function allowed(item) {
    return allowedBaselineMetadata(item?.name, item?.title, item?.description, item?.primary_category?.name,
        ...(Array.isArray(item?.categories) ? item.categories : []).map((x) => x?.name),
        ...(Array.isArray(item?.tags) ? item.tags : []).map((x) => typeof x === 'string' ? x : x?.name));
}

function image(value) {
    try {
        const url = new URL(value, SITE);
        return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
}

function card(item) {
    const drama = item?.drama || item;
    if (item?.type && item.type !== 'drama') return null;
    if (!drama || !allowed(drama)) return null;
    const id = String(drama.id || '');
    if (!UUID.test(id)) return null;
    return {
        vod_id: id,
        vod_name: String(drama.title || item?.title || ''),
        vod_pic: image(drama.cover_url || item?.image_url),
        vod_remarks: drama.episode_count ? `共${drama.episode_count}集` : '',
    };
}

function cards(items) { return (Array.isArray(items) ? items : []).map(card).filter(Boolean); }

async function init() { return {}; }

async function home() {
    const [hot, categories] = await Promise.all([
        getXiangjiao('/api/home/hot?limit=30'), getXiangjiao('/api/categories'),
    ]);
    return {
        class: [{ type_id: 'all', type_name: '全部' },
            ...(Array.isArray(categories) ? categories : []).filter(allowed).map((x) => ({
                type_id: `category:${x.id}`, type_name: x.name,
            }))],
        list: cards(hot?.items),
    };
}

async function category(request) {
    const id = String(request.body?.id || '');
    const page = Math.max(1, Number(request.body?.page) || 1);
    const categoryId = id === 'all' ? '' : id.match(/^category:([0-9a-f-]+)$/i)?.[1];
    if (categoryId === undefined) return { page, pagecount: 1, list: [] };
    if (categoryId) {
        const categories = await getXiangjiao('/api/categories');
        if (!(Array.isArray(categories) ? categories : []).some((item) => item.id === categoryId && allowed(item))) {
            return { page, pagecount: 1, list: [] };
        }
    }
    const key = id;
    let cursor = '';
    for (let n = 1; n < page; n++) {
        const cached = getCursor(`${key}:${n + 1}`);
        if (cached !== undefined) { cursor = cached; continue; }
        const query = new URLSearchParams({ limit: '20' });
        if (categoryId) query.set('category_id', categoryId);
        if (cursor) query.set('cursor', cursor);
        const data = await getXiangjiao(`/api/theater?${query}`);
        cursor = String(data?.next_cursor || '');
        if (!cursor) return { page, pagecount: n, list: [] };
        setCursor(`${key}:${n + 1}`, cursor);
    }
    const query = new URLSearchParams({ limit: '20' });
    if (categoryId) query.set('category_id', categoryId);
    if (cursor) query.set('cursor', cursor);
    const data = await getXiangjiao(`/api/theater?${query}`);
    if (data?.next_cursor) setCursor(`${key}:${page + 1}`, String(data.next_cursor));
    return { page, pagecount: data?.total != null ? Math.max(page, Math.ceil((Number(data.total) || 0) / 20)) : page + (data?.next_cursor ? 1 : 0), list: cards(data?.items) };
}

async function detail(request) {
    const raw = Array.isArray(request.body?.id) ? request.body.id[0] : request.body?.id;
    const id = String(raw || '');
    if (!UUID.test(id)) return { list: [] };
    const [drama, episodes] = await Promise.all([
        getXiangjiao(`/api/dramas/${id}`), getXiangjiao(`/api/dramas/${id}/episodes`),
    ]);
    if (!drama || !allowed(drama)) return { list: [] };
    const entries = (Array.isArray(episodes) ? episodes : []).filter((item) => UUID.test(item?.id || ''))
        .sort((a, b) => Number(a.episode_number) - Number(b.episode_number));
    return { list: [{
        vod_id: id, vod_name: String(drama.title || ''), vod_pic: image(drama.cover_url),
        vod_content: `共${entries.length}集`, vod_remarks: `共${entries.length}集`,
        vod_play_from: '香蕉短剧',
        vod_play_url: entries.map((item) => `第${item.episode_number}集$${id}/${item.id}`).join('#'),
    }] };
}

async function play(request, proxyHls) {
    const [dramaId, episodeId] = String(request.body?.id || '').split('/');
    if (!UUID.test(dramaId || '') || !UUID.test(episodeId || '')) return { parse: 0, url: '' };
    const [drama, episodes] = await Promise.all([
        getXiangjiao(`/api/dramas/${dramaId}`), getXiangjiao(`/api/dramas/${dramaId}/episodes`),
    ]);
    if (!drama || !allowed(drama) || !(Array.isArray(episodes) ? episodes : []).some((item) => item.id === episodeId)) {
        return { parse: 0, url: '' };
    }
    const url = await playXiangjiao(episodeId);
    const playableUrl = await proxyHls(url, request, {
        resolveMaster: true, proxySegments: false, playlistLifetime: 4 * 60 * 60 * 1000,
        refreshUrl: () => playXiangjiao(episodeId),
    });
    return { parse: 0, url: playableUrl, header: { Referer: `${SITE}/`, 'User-Agent': 'Mozilla/5.0' } };
}

async function search(request) {
    const keyword = String(request.body?.wd || '').trim();
    const page = Math.max(1, Number(request.body?.page) || 1);
    if (!keyword || !allowedBaselineMetadata(keyword) || page > 1) return { page, pagecount: 1, list: [] };
    const query = new URLSearchParams({ q: keyword, limit: '30' });
    const data = await getXiangjiao(`/api/search?${query}`);
    return { page, pagecount: 1, list: cards(data?.items) };
}

export default {
    meta: { key: 'xiangjiao', name: '香蕉短剧', type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        const proxyHls = registerHlsProxy(fastify, { Referer: `${SITE}/`, 'User-Agent': 'Mozilla/5.0' });
        fastify.post('/play', request => play(request, proxyHls));
        fastify.post('/search', search);
    },
};
