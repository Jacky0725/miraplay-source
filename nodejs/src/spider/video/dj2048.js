import axios from 'axios';
import { allowedAdultMetadata } from './content-filter.js';
import { imageType, proxyCoverUrl, registerCoverProxy } from './cover-proxy.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '2048成人短剧', SITE = 'https://mdcmai4.xyz';
// Public API base published by the site's current browser bundle.
const API = 'https://mdaiapi.2346dv1m.work/api/v1';
const M3U8_DECODER = 'https://gwbe.jw5cqzrc.work/api/resource-pool/m3u8/decode/by/path';
const CHANNELS = [['heat', '热门短剧'], ['latest', '最新短剧']];
const COVER_HOSTS = new Set(['madou.ymkizv84.work', 'madou-test.ymkizv84.work']);
const COVER_ROUTE = '/cover';
const COVER_XOR_KEY = Buffer.from('2020-zq3-888');
const COVER_XOR_LEN = 100;

export function decode2048Cover(buffer) {
    const buf = Buffer.from(buffer);
    if (imageType(buf)) return buf;
    const limit = Math.min(COVER_XOR_LEN, buf.length);
    for (let i = 0; i < limit; i++) buf[i] ^= COVER_XOR_KEY[i % COVER_XOR_KEY.length];
    return buf;
}

async function load2048Cover(url) {
    const response = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 8000,
        maxContentLength: 5 * 1024 * 1024,
        maxRedirects: 0,
        headers: { Referer: SITE + '/', 'User-Agent': UA },
    });
    return decode2048Cover(response.data);
}

function coverUrl(value, request) {
    const url = httpUrl(value, SITE);
    return url ? proxyCoverUrl(url, request, COVER_HOSTS, COVER_ROUTE) : '';
}
export function playbackUrl2048(value) {
    const raw = typeof value === 'string' ? value.trim() : '';
    const url = httpUrl(raw, SITE);
    if (!url) return '';
    const parsed = new URL(url);
    const proxy = parsed.pathname.endsWith('/api/v1/m3u8/proxy');
    const decoded = parsed.pathname.endsWith('/m3u8/decode/by/path');
    const path = (proxy || decoded ? parsed.searchParams.get('path') || '' : parsed.pathname).replace(/^\/+/, '');
    if (path.startsWith('short-drama-preview/')) throw sourceError(NAME, '网站仅提供预览，完整播放需要原站授权', 403);
    if (!path.toLowerCase().endsWith('.m3u8') || decoded) return url;
    if (/^(?:https?:)?\/\//i.test(raw) && !proxy && (!/^(?:jpd|jpg)\//i.test(path) || parsed.search)) return url;
    return `${M3U8_DECODER}?${new URLSearchParams({ path })}`;
}
async function api(path, params = {}) {
    const { data } = await fetchSource(NAME, API + path, { params: { productId: 1, ...params }, headers: { Referer: SITE + '/' } });
    if (Number(data?.code) !== 200 || !data.data) throw sourceError(NAME, '接口未返回有效数据或没有观看权限');
    return data.data;
}
function card(item, request) {
    if (!allowed(item) || !/^\d+$/.test(String(item.id))) return null;
    return { vod_id: String(item.id), vod_name: String(item.title || ''), vod_pic: coverUrl(item.coverUrl, request), vod_remarks: `共${Number(item.episodeCount) || 0}集` };
}
async function catalog(id, page, request) {
    const data = await api('/short-dramas', { sortBy: id, page, size: 12 });
    if (!Array.isArray(data.items)) throw sourceError(NAME, '目录数据格式已变化');
    return { page, pagecount: Math.max(1, Number(data.totalPages) || 1), list: data.items.map(item => card(item, request)).filter(Boolean) };
}
async function getDetail(id) {
    const data = await api(`/short-dramas/${id}`);
    if (String(data.id) !== id || !Array.isArray(data.episodes)) throw sourceError(NAME, '详情数据格式已变化');
    return data;
}
export default {
    meta: { key: 'dj2048', name: NAME, type: 3, searchable: 0, quickSearch: 0 },
    api: async fastify => {
        registerCoverProxy(fastify, { hosts: COVER_HOSTS, route: COVER_ROUTE, loadCover: load2048Cover });
        await registerSource({ key: 'dj2048', name: NAME, searchable: 0, quickSearch: 0 }, {
            home: async request => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await catalog('heat', 1, request)) }),
            category: request => CHANNELS.some(([id]) => id === itemId(request)) ? catalog(itemId(request), pageNumber(request), request) : { list: [], page: 1, pagecount: 1 },
            // The public search endpoint covers single videos rather than this short-drama catalog.
            search: async request => ({ page: pageNumber(request), pagecount: 1, list: [] }),
            detail: async request => {
                const id = itemId(request);
                if (!/^\d+$/.test(id)) return { list: [] };
                const data = await getDetail(id);
                return detailResult(NAME, id, data, data.episodes.filter(ep => /^\d+$/.test(String(ep.episodeNo))).map(ep => ({
                    id: `${id}/${ep.episodeNo}`, title: ep.titleOverride || ep.title || `第${ep.episodeNo}集`,
                })), coverUrl(data.coverUrl, request));
            },
            play: async request => {
                const match = itemId(request).match(/^(\d+)\/(\d+)$/);
                if (!match) return { parse: 0, url: '' };
                const [, id, number] = match, data = await getDetail(id);
                const ep = data.episodes.find(x => String(x.episodeNo) === number);
                if (!allowed(data) || !ep || !allowedAdultMetadata(ep.titleOverride || ep.title || '正片')) return { parse: 0, url: '' };
                const url = playbackUrl2048(ep.videoUrl);
                if (!url) throw sourceError(NAME, '该集没有返回授权播放地址', 403);
                return { parse: 0, url, header: { Referer: SITE + '/', Origin: SITE, 'User-Agent': UA } };
            },
        }).api(fastify);
    },
};
