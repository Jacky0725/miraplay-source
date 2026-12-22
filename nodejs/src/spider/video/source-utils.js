import axios from 'axios';
import { allowedAdultMetadata, cleanEpisodeTitle } from './content-filter.js';

export const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';

export function httpUrl(value, base) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
        const url = new URL(value.trim(), base);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
}

export function allowed(item) {
    if (!item || typeof item !== 'object') return false;
    const tags = Array.isArray(item.tags) ? item.tags : String(item.tags || '').split(/[,，]/);
    return allowedAdultMetadata(item.title, item.name, item.vod_name, item.description, item.intro,
        item.vod_content, item.vod_desc, item.category, item.type_name,
        ...tags.map((tag) => typeof tag === 'string' ? tag : tag?.name));
}

export function pageNumber(request) {
    const page = Number(request.body?.page);
    return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

export function itemId(request) {
    const raw = request.body?.id;
    return String((Array.isArray(raw) ? raw[0] : raw) || '');
}

export function sourceError(name, message, statusCode = 502) {
    return Object.assign(new Error(`${name}：${message}`), { statusCode });
}

export async function fetchSource(name, url, options = {}) {
    try {
        return await axios.request({
            url, timeout: 12000, maxContentLength: 6 * 1024 * 1024, maxBodyLength: 1024 * 1024,
            ...options, headers: { 'User-Agent': UA, ...options.headers },
        });
    } catch (error) {
        const status = error.response?.status;
        throw sourceError(name, status ? `上游请求失败（HTTP ${status}）` : '连接失败或超时',
            [401, 403, 404, 429].includes(status) ? status : 502);
    }
}

export function paged(list, page, total, limit, hasNext) {
    const count = Number(total);
    const pagecount = total != null && Number.isFinite(count) && count >= 0 ? Math.max(1, Math.ceil(count / limit)) :
        page + (hasNext ? 1 : 0);
    return { page, pagecount, list };
}

export function detailResult(name, id, item, episodes, picture = '') {
    if (!allowed(item)) return { list: [] };
    const entries = episodes.filter((ep) => ep.id && allowedAdultMetadata(ep.title || '正片'));
    return { list: [{
        vod_id: id, vod_name: String(item.title || item.name || ''), vod_pic: picture,
        vod_content: String(item.description || item.intro || ''), vod_remarks: `共${entries.length}集`,
        vod_play_from: name,
        vod_play_url: entries.map((ep, i) => `${cleanEpisodeTitle(ep.title, `第${i + 1}集`)}$${ep.id}`).join('#'),
    }] };
}

export function withDirectLine(name, result) {
    const item = result.list?.[0];
    if (!item?.vod_play_url) return result;
    const directUrl = item.vod_play_url.split('#').map((entry) => {
        const cut = entry.indexOf('$');
        return cut < 0 ? entry : `${entry.slice(0, cut + 1)}direct:${entry.slice(cut + 1)}`;
    }).join('#');
    return { list: [{ ...item, vod_play_from: `${name}$$$原站直连`, vod_play_url: `${item.vod_play_url}$$$${directUrl}` }] };
}

export function extractEdgePlayback(name, media, base, expectedEp) {
    if (expectedEp !== undefined && Number(media.ep_num ?? media.ep) !== Number(expectedEp)) {
        throw sourceError(name, '返回的选集不匹配');
    }
    if (media.manifest_method !== 'GET') throw sourceError(name, '站点返回了暂不支持的媒体请求方式');
    const url = [media.streams?.main, media.streams?.hevc].map((x) => httpUrl(x)).find(Boolean);
    if (!url) throw sourceError(name, '该集未返回公开播放地址，请在原站检查登录或解锁要求', 403);
    const cdn = media.cdn || {};
    const auth = cdn.m3u8Enabled && /^[A-Za-z0-9-]+$/.test(cdn.authKey || '') && typeof cdn.authValue === 'string'
        ? { [cdn.authKey]: cdn.authValue }
        : {};
    return { url, header: { Referer: `${base.replace(/\/$/, '')}/`, 'User-Agent': UA, ...auth } };
}

export function registerSource(meta, handlers) {
    return { meta: { type: 3, searchable: 1, quickSearch: 1, ...meta }, api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        for (const action of ['home', 'category', 'search', 'detail', 'play']) fastify.post(`/${action}`, handlers[action]);
    } };
}

// Read an inline JSON assignment without running the surrounding page scripts.
export function inlineJson(text, marker) {
    const start = text.indexOf(marker);
    if (start < 0) return null;
    const assignment = text.slice(start + marker.length).match(/^\s*=\s*/);
    if (!assignment) return null;
    const offset = start + marker.length + assignment[0].length;
    if (text[offset] !== '{') return null;
    let depth = 0, quoted = false, escaped = false;
    for (let i = offset; i < Math.min(text.length, offset + 2 * 1024 * 1024); i++) {
        const char = text[i];
        if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) {
            try { return JSON.parse(text.slice(offset, i + 1)); } catch { return null; }
        }
    }
    return null;
}
