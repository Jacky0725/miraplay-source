import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { publicCover } from './cover-url.js';
import { registerHlsProxy } from './hls-proxy.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '西瓜短剧';
const SITE = 'https://xiguaai.net';
const PLAY_HEADERS = { Referer: `${SITE}/`, 'User-Agent': UA };
const CHANNELS = [
    ['ai-xiguayuanchuang', '西瓜原创'],
    ['ai-duanju', 'AI短剧'],
    ['ai-manju', 'AI漫剧'],
    ['ai-mogai', 'AI魔改'],
];

function card(item) {
    if (!allowed(item) || !/^\d+$/.test(String(item?.id || ''))) return null;
    const count = Number(item.episode_count || item.total_episodes) || 0;
    return {
        vod_id: String(item.id),
        vod_name: String(item.title || ''),
        vod_pic: publicCover(item.cover, SITE),
        vod_remarks: `${item.is_finished ? '全' : '更新至'}${count}集`,
    };
}

async function catalog(id, page) {
    const response = await fetchSource(NAME, `${SITE}/api/videos/category/${id}`, {
        params: { page, size: 20, sort: 'latest' },
        maxRedirects: 0,
        headers: { Referer: `${SITE}/`, Accept: 'application/json' },
    });
    const data = response.data?.data;
    if (Number(response.data?.status) !== 1 || !Array.isArray(data?.items)) {
        throw sourceError(NAME, '目录数据格式已变化');
    }
    return {
        page,
        pagecount: Math.max(1, Number(data.pagination?.pages) || page),
        list: data.items.map(card).filter(Boolean),
    };
}

async function getDetail(id) {
    const response = await fetchSource(NAME, `${SITE}/video/${id}/`, {
        maxRedirects: 0,
        responseType: 'text',
        headers: { Referer: `${SITE}/`, Accept: 'text/html' },
    });
    const $ = cheerio.load(response.data);
    if (!$('title').text().includes('西瓜')) throw sourceError(NAME, '返回了无法识别的站点页面');
    let data;
    try { data = JSON.parse($('#videoInitialData').text()); }
    catch { throw sourceError(NAME, '无法读取剧集数据'); }
    if (String(data?.id) !== id) throw sourceError(NAME, '返回的剧集编号不匹配');

    const numbers = new Set();
    $('a[data-ep-id]').each((_i, node) => {
        const link = $(node);
        const value = Number(link.attr('data-ep-id'));
        const href = httpUrl(link.attr('href'), SITE);
        if (!Number.isSafeInteger(value) || value <= 0 || !href) return;
        const parsed = new URL(href);
        if (parsed.origin === SITE && parsed.pathname === `/video/${id}/${value > 1 ? `ep-${value}/` : ''}`) {
            numbers.add(value);
        }
    });
    return { data, episodes: [...numbers].sort((a, b) => a - b) };
}

function withDirectLine(result) {
    const item = result.list?.[0];
    if (!item?.vod_play_url) return result;
    const directUrl = item.vod_play_url.split('#').map((entry) => {
        const cut = entry.indexOf('$');
        return cut < 0 ? entry : `${entry.slice(0, cut + 1)}direct:${entry.slice(cut + 1)}`;
    }).join('#');
    return { list: [{ ...item, vod_play_from: `${NAME}$$$原站直连`, vod_play_url: `${item.vod_play_url}$$$${directUrl}` }] };
}

async function fetchPlayback(id, ep) {
    const response = await fetchSource(NAME, `${SITE}/api/videos/${id}/episodes/${ep}/playback`, {
        method: 'POST',
        data: {},
        maxRedirects: 0,
        headers: { Referer: `${SITE}/`, Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    const media = response.data?.data;
    if (Number(response.data?.status) !== 1 || !media) {
        throw sourceError(NAME, '网站未授权该集播放', 403);
    }
    if (Number(media.ep_num ?? media.ep) !== Number(ep)) throw sourceError(NAME, '返回的选集不匹配');
    if (media.manifest_method !== 'GET') throw sourceError(NAME, '站点返回了暂不支持的媒体请求方式');
    const url = [media.streams?.main, media.streams?.hevc].map((x) => httpUrl(x)).find(Boolean);
    if (!url) throw sourceError(NAME, '该集未返回公开播放地址，请在原站检查登录或解锁要求', 403);
    const cdn = media.cdn || {};
    const auth = cdn.m3u8Enabled && /^[A-Za-z0-9-]+$/.test(cdn.authKey || '') && typeof cdn.authValue === 'string'
        ? { [cdn.authKey]: cdn.authValue }
        : {};
    return { url, header: { ...PLAY_HEADERS, ...auth } };
}

export default {
    meta: { key: 'xiguadj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        const proxyHls = registerHlsProxy(fastify, PLAY_HEADERS);
        await registerSource({ key: 'xiguadj', name: NAME }, {
            home: async () => ({
                class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })),
                ...(await catalog('ai-xiguayuanchuang', 1)),
            }),
            category: (request) => {
                const id = itemId(request);
                return CHANNELS.some(([key]) => key === id)
                    ? catalog(id, pageNumber(request))
                    : { page: 1, pagecount: 1, list: [] };
            },
            detail: async (request) => {
                const id = itemId(request);
                if (!/^\d+$/.test(id)) return { list: [] };
                const info = await getDetail(id);
                return withDirectLine(detailResult(
                    NAME,
                    id,
                    info.data,
                    info.episodes.map((ep) => ({ id: `${id}/${ep}`, title: `第${ep}集` })),
                    publicCover(info.data.coverSrc || info.data.posterSrc, SITE),
                ));
            },
            play: async (request) => {
                const raw = itemId(request);
                const direct = raw.startsWith('direct:');
                const match = raw.replace(/^direct:/, '').match(/^(\d+)\/([1-9]\d*)$/);
                if (!match) return { parse: 0, url: '' };
                const [, id, ep] = match;
                const info = await getDetail(id);
                if (!allowed(info.data) || !info.episodes.includes(Number(ep))) return { parse: 0, url: '' };
                const { url, header } = await fetchPlayback(id, ep);
                if (!direct && new URL(url).pathname.toLowerCase().endsWith('.m3u8')) {
                    const local = await proxyHls(url, request, {
                        headers: header,
                        refreshUrl: async () => (await fetchPlayback(id, ep)).url,
                    });
                    if (local !== url) return { parse: 0, url: local };
                }
                return { parse: 0, url, header };
            },
            search: async (request) => {
                const keyword = String(request.body?.wd || '').trim();
                const page = pageNumber(request);
                if (!keyword || !allowedAdultMetadata(keyword)) return { page, pagecount: 1, list: [] };
                const response = await fetchSource(NAME, `${SITE}/search/`, {
                    params: { keyword, page },
                    maxRedirects: 0,
                    responseType: 'text',
                    headers: { Referer: `${SITE}/`, Accept: 'text/html' },
                });
                const $ = cheerio.load(response.data);
                const list = [];
                const seen = new Set();
                const cards = $('.hg-list-page .hg-drama-card').length ? $('.hg-list-page .hg-drama-card') : $('.hg-drama-card');
                cards.each((_i, node) => {
                    const block = $(node);
                    const id = block.find('a[href]').first().attr('href')?.match(/^\/(?:detail|video)\/(\d+)\/$/)?.[1];
                    const item = {
                        id,
                        title: block.find('.hg-drama-card__title').text().trim(),
                        description: block.find('.hg-drama-card__desc').text().trim(),
                        tags: block.find('.hg-drama-card__tags a').map((_j, tag) => $(tag).text().trim()).get(),
                    };
                    if (!id || seen.has(id) || !allowed(item)) return;
                    seen.add(id);
                    list.push({
                        vod_id: id,
                        vod_name: item.title,
                        vod_pic: publicCover(block.find('img').attr('data-src') || block.find('img').attr('src'), SITE),
                        vod_remarks: block.find('.hg-drama-card__episode').text().trim(),
                    });
                });
                let pagecount = page;
                $('[data-pages]').each((_i, n) => { pagecount = Math.max(pagecount, Number($(n).attr('data-pages')) || 0); });
                $('a[href]').each((_i, n) => {
                    const value = httpUrl($(n).attr('href'), SITE);
                    if (!value) return;
                    const parsed = new URL(value);
                    if (parsed.origin === SITE && parsed.pathname.startsWith('/search/')) {
                        pagecount = Math.max(pagecount, Number(parsed.searchParams.get('page')) || 0);
                    }
                });
                return { page, pagecount, list };
            },
        }).api(fastify);
    },
};
