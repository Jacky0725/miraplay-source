import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { publicCover } from './cover-url.js';
import { registerHlsProxy } from './hls-proxy.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '黄果短剧榜';
const SITE = 'https://huangguotop.com';
const PLAY_HEADERS = { Referer: `${SITE}/`, 'User-Agent': UA };
const CHANNELS = [
    ['ai-duanju', 'AI短剧'],
    ['ai-manju', 'AI漫剧'],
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
    const response = await fetchSource(NAME, `${SITE}/api/videos/${id}`, {
        maxRedirects: 0,
        headers: { Referer: `${SITE}/`, Accept: 'application/json' },
    });
    const data = response.data?.data;
    if (Number(response.data?.status) !== 1 || !data || String(data.id) !== id) {
        throw sourceError(NAME, '无法读取剧集数据');
    }
    const episodes = (Array.isArray(data.episodes) ? data.episodes : [])
        .filter((ep) => Number.isSafeInteger(Number(ep?.ep_num)) && Number(ep.ep_num) > 0)
        .sort((a, b) => Number(a.ep_num) - Number(b.ep_num));
    return { data, episodes };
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
    meta: { key: 'huangguotop', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        const proxyHls = registerHlsProxy(fastify, PLAY_HEADERS);
        await registerSource({ key: 'huangguotop', name: NAME }, {
            home: async () => ({
                class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })),
                ...(await catalog('ai-duanju', 1)),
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
                const { data, episodes } = await getDetail(id);
                return withDirectLine(detailResult(
                    NAME,
                    id,
                    data,
                    episodes.map((ep) => {
                        const n = Number(ep.ep_num);
                        const rawTitle = String(ep.title || '').trim();
                        const title = !rawTitle || rawTitle.length > 20 ? `第${n}集` : rawTitle;
                        return { id: `${id}/${n}`, title };
                    }),
                    publicCover(data.cover, SITE),
                ));
            },
            play: async (request) => {
                const raw = itemId(request);
                const direct = raw.startsWith('direct:');
                const match = raw.replace(/^direct:/, '').match(/^(\d+)\/([1-9]\d*)$/);
                if (!match) return { parse: 0, url: '' };
                const [, id, ep] = match;
                const { data, episodes } = await getDetail(id);
                if (!allowed(data) || !episodes.some((item) => Number(item.ep_num) === Number(ep))) {
                    return { parse: 0, url: '' };
                }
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
                $('li.sr[data-video-id]').each((_i, node) => {
                    const block = $(node);
                    const id = String(block.attr('data-video-id') || '').trim();
                    const title = block.find('h2').first().text().trim();
                    const description = block.find('.sr-t').first().text().trim();
                    if (!/^\d+$/.test(id) || seen.has(id) || !allowed({ title, description })) return;
                    seen.add(id);
                    const rawImg = block.find('img').attr('data-src') || block.find('img').attr('src') || '';
                    const vod_pic = rawImg.includes('placeholder-tall') ? '' : publicCover(rawImg, SITE);
                    list.push({
                        vod_id: id,
                        vod_name: title,
                        vod_pic,
                        vod_remarks: block.find('.pv.sc').first().text().trim(),
                    });
                });
                let pagecount = page;
                $('a[href*="page="]').each((_i, n) => {
                    const value = httpUrl($(n).attr('href'), SITE);
                    if (!value) return;
                    const p = Number(new URL(value).searchParams.get('page'));
                    if (Number.isSafeInteger(p) && p > 0) pagecount = Math.max(pagecount, p);
                });
                return { page, pagecount, list };
            },
        }).api(fastify);
    },
};
