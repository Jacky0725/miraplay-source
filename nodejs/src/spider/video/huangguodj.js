import * as cheerio from 'cheerio';
import { isIP } from 'net';
import { allowedAdultMetadata } from './content-filter.js';
import { publicCover } from './cover-url.js';
import { createHuangguoEdge } from './huangguo-edge.js';
import { registerHlsProxy } from './hls-proxy.js';
import { allowed, detailResult, fetchSource, httpUrl, inlineJson, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '黄果短剧';
const PRIMARY = 'https://huangguoai.com';
const PUBLISH = 'https://huangguotv.github.io/publish.js';
const CHANNELS = [['ai-duanju', 'AI短剧'], ['ai-manju', 'AI漫剧']];

export function publishedHuangguoOrigins(script) {
    const list = script.match(/const\s+SPEED_LINES\s*=\s*\[([\s\S]*?)\];/)?.[1] || '';
    const origins = new Set([PRIMARY]);
    for (const match of list.matchAll(/\burl:\s*['"](https:\/\/[^'"]+)['"]/g)) {
        try {
            const url = new URL(match[1]);
            if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
                !isIP(url.hostname) && url.hostname.includes('.') && url.pathname === '/' && !url.search && !url.hash) origins.add(url.origin);
        } catch { /* Ignore malformed published URLs. */ }
    }
    return [...origins].slice(0, 6);
}

export default {
    meta: { key: 'huangguodj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async fastify => {
        let current, discovery;
        const encryptedOrigins = new Set(), edgePlayback = createHuangguoEdge();
        const proxyHls = registerHlsProxy(fastify, { Referer: `${PRIMARY}/`, 'User-Agent': UA });
        async function validate(origin) {
            const response = await fetchSource(NAME, origin + '/', { maxRedirects: 0, responseType: 'text' });
            const $ = cheerio.load(response.data);
            if (!$('title').text().includes('黄果') || !$('.hg-drama-card').length) throw sourceError(NAME, '官方线路返回了无法识别的页面');
            if (inlineJson(String(response.data), 'window.__cloudfrontCompat')?.encryptedAPIEnabled === true) encryptedOrigins.add(origin);
        }
        async function discover(exclude = '') {
            if (exclude !== PRIMARY) {
                try { await validate(PRIMARY); return PRIMARY; } catch { /* Try only officially published routes. */ }
            }
            const { data } = await fetchSource(NAME, PUBLISH, { maxRedirects: 0, responseType: 'text' });
            for (const origin of publishedHuangguoOrigins(String(data)).slice(1)) {
                if (origin === exclude) continue;
                try { await validate(origin); return origin; } catch { /* Try the next published route. */ }
            }
            throw sourceError(NAME, '官方主站与发布页线路暂时无法访问');
        }
        async function origin() {
            if (current) return current;
            discovery ??= discover().finally(() => { discovery = null; });
            current = await discovery;
            return current;
        }
        async function request(path, params, json = false, method = 'GET') {
            for (let attempt = 0; attempt < 2; attempt++) {
                const base = await origin();
                try {
                    if (json && method === 'POST' && encryptedOrigins.has(base)) {
                        const packet = await edgePlayback(base, path);
                        if (Number(packet?.status) !== 1 || !packet.data) throw sourceError(NAME, '网站未授权该集播放', 403);
                        return { data: packet.data, base };
                    }
                    const response = await fetchSource(NAME, base + path, { method, ...(method === 'POST' ? { data: {} } : { params }), maxRedirects: 0,
                        headers: { Referer: base + '/', Accept: json ? 'application/json' : 'text/html' } });
                    if (json) {
                        if (Number(response.data?.status) !== 1 || !response.data.data) throw sourceError(NAME, '接口未返回授权数据', 403);
                        return { data: response.data.data, base };
                    }
                    const $ = cheerio.load(response.data);
                    if (!$('title').text().includes('黄果')) throw sourceError(NAME, '返回了无法识别的站点页面');
                    return { $, base };
                } catch (error) {
                    if (attempt || error.statusCode !== 502) throw error;
                    current = null;
                    discovery ??= discover(base).finally(() => { discovery = null; });
                    current = await discovery;
                }
            }
        }
        const card = (item, base) => allowed(item) && /^\d+$/.test(String(item.id)) ? {
            vod_id: String(item.id), vod_name: String(item.title || ''), vod_pic: publicCover(item.cover, base),
            vod_remarks: `更新至${Number(item.episode_count || item.total_episodes) || 0}集`,
        } : null;
        async function catalog(id, page) {
            const { data, base } = await request(`/api/videos/category/${id}`, { page, size: 20, sort: 'latest' }, true);
            if (!Array.isArray(data.items)) throw sourceError(NAME, '目录数据格式已变化');
            return { page, pagecount: Math.max(1, Number(data.pagination?.pages) || page), list: data.items.map(x => card(x, base)).filter(Boolean) };
        }
        async function getDetail(id) {
            const page = await request(`/video/${id}/`);
            let data;
            try { data = JSON.parse(page.$('#videoInitialData').text()); } catch { throw sourceError(NAME, '无法读取剧集数据'); }
            if (String(data.id) !== id) throw sourceError(NAME, '返回的剧集编号不匹配');
            const numbers = new Set();
            page.$('a[data-ep-id]').each((_i, n) => {
                const link = page.$(n), value = Number(link.attr('data-ep-id'));
                const href = httpUrl(link.attr('href'), page.base);
                if (Number.isSafeInteger(value) && value > 0 && href && new URL(href).origin === page.base &&
                    new URL(href).pathname === `/video/${id}/${value > 1 ? `ep-${value}/` : ''}`) numbers.add(value);
            });
            return { ...page, data, episodes: [...numbers].sort((a, b) => a - b) };
        }
        await registerSource({ key: 'huangguodj', name: NAME }, {
            home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await catalog('ai-duanju', 1)) }),
            category: req => CHANNELS.some(([id]) => id === itemId(req)) ? catalog(itemId(req), pageNumber(req)) : { list: [], page: 1, pagecount: 1 },
            detail: async req => {
                const id = itemId(req);
                if (!/^\d+$/.test(id)) return { list: [] };
                const info = await getDetail(id);
                const result = detailResult(NAME, id, info.data, info.episodes.map(ep => ({ id: `${id}/${ep}`, title: `第${ep}集` })), publicCover(info.data.coverSrc || info.data.posterSrc, info.base));
                const entry = result.list?.[0];
                if (!entry?.vod_play_url) return result;
                const directUrl = entry.vod_play_url.split('#').map(part => {
                    const cut = part.indexOf('$');
                    return cut < 0 ? part : `${part.slice(0, cut + 1)}direct:${part.slice(cut + 1)}`;
                }).join('#');
                return { list: [{ ...entry, vod_play_from: `${NAME}$$$原站直连`, vod_play_url: `${entry.vod_play_url}$$$${directUrl}` }] };
            },
            play: async req => {
                const raw = itemId(req);
                const direct = raw.startsWith('direct:');
                const match = raw.replace(/^direct:/, '').match(/^(\d+)\/([1-9]\d*)$/);
                if (!match) return { parse: 0, url: '' };
                const [, id, ep] = match, info = await getDetail(id);
                if (!allowed(info.data) || !info.episodes.includes(Number(ep))) return { parse: 0, url: '' };
                const fetchPlayback = async () => {
                    const { data, base } = await request(`/api/videos/${id}/episodes/${ep}/playback`, undefined, true, 'POST');
                    if (Number(data.ep) !== Number(ep)) throw sourceError(NAME, '返回的选集不匹配');
                    if (data.manifest_method !== 'GET') throw sourceError(NAME, '站点返回了暂不支持的媒体请求方式');
                    const url = [data.streams?.main, data.streams?.hevc].map(x => httpUrl(x)).find(Boolean);
                    if (!url) throw sourceError(NAME, '该集未返回公开播放地址，请在原站检查登录或解锁要求', 403);
                    const cdn = data.cdn || {};
                    const auth = cdn.m3u8Enabled && /^[A-Za-z0-9-]+$/.test(cdn.authKey || '') && typeof cdn.authValue === 'string' ? { [cdn.authKey]: cdn.authValue } : {};
                    return { url, header: { Referer: base + '/', 'User-Agent': UA, ...auth } };
                };
                const { url, header } = await fetchPlayback();
                if (!direct && new URL(url).pathname.toLowerCase().endsWith('.m3u8')) {
                    const local = await proxyHls(url, req, { headers: header, refreshUrl: async () => (await fetchPlayback()).url });
                    if (local !== url) return { parse: 0, url: local };
                }
                return { parse: 0, url, header };
            },
            search: async req => {
                const keyword = String(req.body?.wd || '').trim(), page = pageNumber(req);
                if (!allowedAdultMetadata(keyword)) return { list: [], page, pagecount: 1 };
                const { $, base } = await request('/search/', { keyword, page });
                const list = [], seen = new Set();
                $('.hg-list-page .hg-drama-card').each((_i, node) => {
                    const block = $(node), id = block.find('a[href]').first().attr('href')?.match(/^\/video\/(\d+)\/$/)?.[1];
                    const item = { id, title: block.find('.hg-drama-card__title').text().trim(), description: block.find('.hg-drama-card__desc').text().trim(),
                        tags: block.find('.hg-drama-card__tags a').map((_j, tag) => $(tag).text().trim()).get(),
                        cover: block.find('img').attr('data-src') || block.find('img').attr('src') };
                    const entry = card(item, base);
                    if (!entry || seen.has(id)) return;
                    seen.add(id); list.push(entry);
                });
                let pages = page;
                $('[data-pages]').each((_i, n) => { pages = Math.max(pages, Number($(n).attr('data-pages')) || 0); });
                return { page, pagecount: pages, list };
            },
        }).api(fastify);
    },
};
