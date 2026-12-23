import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { publicCover } from './cover-url.js';
import { registerHlsProxy } from './hls-proxy.js';
import { allowed, detailResult, extractEdgePlayback, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA, withDirectLine } from './source-utils.js';

const NAME = '黄果短剧榜';
const SITE = 'https://huangguotop.com';
const PLAY_HEADERS = { Referer: `${SITE}/`, 'User-Agent': UA };
const CHANNELS = [
    ['ai-duanju', 'AI短剧'],
    ['ai-manju', 'AI漫剧'],
    ['rank:hot', '热播榜'],
    ['rank:soar', '飙升榜'],
    ['rank:new', '新剧榜'],
    ['rank:good', '好评榜'],
    ['rank:end', '完结榜'],
];
const RANK_PATHS = {
    'rank:hot': '/rank/',
    'rank:soar': '/rank/soar/',
    'rank:new': '/rank/new/',
    'rank:good': '/rank/good/',
    'rank:end': '/rank/end/',
};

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

async function rankCatalog(id, page) {
    if (page > 1) return { page, pagecount: 1, list: [] };
    const response = await fetchSource(NAME, `${SITE}${RANK_PATHS[id]}`, {
        maxRedirects: 0,
        responseType: 'text',
        headers: { Referer: `${SITE}/`, Accept: 'text/html' },
    });
    const $ = cheerio.load(response.data);
    const list = [];
    const seen = new Set();
    $('.cdw.topw, li.rk').each((_i, node) => {
        const block = $(node);
        const idMatch = block.find('a[href^="/detail/"]').first().attr('href')?.match(/^\/detail\/(\d+)\/$/);
        const vodId = idMatch?.[1] || '';
        const title = block.find('h3').first().text().trim();
        const tags = block.find('.tg a').map((_j, tag) => $(tag).text().trim()).get();
        const remarks = block.find('.ep').first().text().trim() || block.find('p').first().text().trim();
        if (!/^\d+$/.test(vodId) || seen.has(vodId) || !allowed({ title, description: remarks, tags })) return;
        seen.add(vodId);
        const rawImg = block.find('img').first().attr('data-src') || block.find('img').first().attr('src') || '';
        const vod_pic = rawImg.includes('placeholder-tall') ? '' : publicCover(rawImg, SITE);
        list.push({ vod_id: vodId, vod_name: title, vod_pic, vod_remarks: remarks });
    });
    return { page: 1, pagecount: 1, list };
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
    return extractEdgePlayback(NAME, media, SITE, ep);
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
                if (RANK_PATHS[id]) return rankCatalog(id, pageNumber(request));
                return CHANNELS.some(([key]) => key === id)
                    ? catalog(id, pageNumber(request))
                    : { page: 1, pagecount: 1, list: [] };
            },
            detail: async (request) => {
                const id = itemId(request);
                if (!/^\d+$/.test(id)) return { list: [] };
                const { data, episodes } = await getDetail(id);
                return withDirectLine(NAME, detailResult(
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
