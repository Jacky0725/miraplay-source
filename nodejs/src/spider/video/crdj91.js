import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { publicCover } from './cover-url.js';
import { registerHlsProxy } from './hls-proxy.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '91成人短剧';
const SITE = 'https://91crdjai.com';
const PLAY_HEADERS = { Referer: `${SITE}/`, 'User-Agent': UA };
const CHANNELS = [
    ['duanju', '短剧'],
    ['manju', '漫剧'],
    ['zhenrenju', '真人剧'],
    ['shipin', '视频'],
];
const ITEM_PATH = /^(duanju|manju|zhenrenju|shipin)\/(\d+-[a-zA-Z0-9_-]+)$/;
const ITEM_HREF = /^\/(duanju|manju|zhenrenju|shipin)\/(\d+-[a-zA-Z0-9_-]+)\/$/;

function parseCards($) {
    const list = [];
    const seen = new Set();
    $('a[href]').each((_i, node) => {
        const link = $(node);
        if (link.closest('.pm-ssp-card, [data-ssp-shell]').length) return;
        const href = link.attr('href') || '';
        const match = href.match(ITEM_HREF);
        if (!match) return;
        const vodId = `${match[1]}/${match[2]}`;
        if (seen.has(vodId)) return;
        const container = link.closest('article, li, .card, .video-card, div');
        const img = container.find('img.p-img, img').first();
        const rawSrc = img.attr('data-src') || img.attr('src') || '';
        const vodPic = rawSrc.startsWith('data:') ? '' : publicCover(rawSrc, SITE);
        const title = img.attr('alt')?.trim()
            || container.find('h2, h3, .title, .name').first().text().trim()
            || link.attr('title')?.trim()
            || link.text().trim();
        if (!title || !allowed({ title })) return;
        seen.add(vodId);
        list.push({
            vod_id: vodId,
            vod_name: title,
            vod_pic: vodPic,
            vod_remarks: container.find('.eps-flag').first().text().trim(),
        });
    });
    return list;
}

async function catalog(id, page) {
    const path = page > 1 ? `/${id}/page/${page}/` : `/${id}/`;
    const response = await fetchSource(NAME, `${SITE}${path}`, {
        maxRedirects: 0,
        responseType: 'text',
        headers: { Referer: `${SITE}/`, Accept: 'text/html' },
    });
    const $ = cheerio.load(response.data);
    let pagecount = page;
    $(`a[href^="/${id}/page/"]`).each((_i, node) => {
        const num = Number(($(node).attr('href') || '').match(/\/page\/(\d+)\//)?.[1]);
        if (Number.isSafeInteger(num) && num > 0) pagecount = Math.max(pagecount, num);
    });
    return { page, pagecount, list: parseCards($) };
}

async function getDetail(vodId) {
    const match = vodId.match(ITEM_PATH);
    if (!match) throw sourceError(NAME, '无效的剧集标识', 400);
    const numericId = match[2].split('-')[0];
    const response = await fetchSource(NAME, `${SITE}/${vodId}/1/`, {
        maxRedirects: 0,
        responseType: 'text',
        headers: { Referer: `${SITE}/`, Accept: 'text/html' },
    });
    const $ = cheerio.load(response.data);
    let data;
    try { data = JSON.parse($('#playInitialData').text()); }
    catch { throw sourceError(NAME, '无法读取剧集数据'); }
    if (String(data?.id) !== numericId) throw sourceError(NAME, '返回的剧集编号不匹配');
    const eps = (Array.isArray(data.eps) ? data.eps : [])
        .filter((ep) => Number.isSafeInteger(Number(ep?.n)) && Number(ep.n) > 0)
        .sort((a, b) => Number(a.n) - Number(b.n));
    return { data, eps, numericId };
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

async function fetchPlayback(numericId, ep) {
    const response = await fetchSource(NAME, `${SITE}/api/videos/${numericId}/episodes/${ep}/playback`, {
        method: 'POST',
        data: {},
        maxRedirects: 0,
        headers: { Referer: `${SITE}/`, Accept: 'application/json', 'Content-Type': 'application/json' },
    });
    const media = response.data?.data;
    if (Number(response.data?.status) !== 1 || !media) {
        throw sourceError(NAME, '网站未授权该集播放', 403);
    }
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
    meta: { key: 'crdj91', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        const proxyHls = registerHlsProxy(fastify, PLAY_HEADERS);
        await registerSource({ key: 'crdj91', name: NAME }, {
            home: async () => ({
                class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })),
                ...(await catalog('duanju', 1)),
            }),
            category: (request) => {
                const id = itemId(request);
                return CHANNELS.some(([key]) => key === id)
                    ? catalog(id, pageNumber(request))
                    : { page: 1, pagecount: 1, list: [] };
            },
            detail: async (request) => {
                const id = itemId(request);
                if (!ITEM_PATH.test(id)) return { list: [] };
                const { data, eps } = await getDetail(id);
                return withDirectLine(detailResult(
                    NAME,
                    id,
                    { title: data.title, description: data.description },
                    eps.map((ep) => {
                        const n = Number(ep.n);
                        const rawTitle = String(ep.title || '').trim();
                        return { id: `${id}/${n}`, title: rawTitle && rawTitle.length <= 20 ? rawTitle : `第${n}集` };
                    }),
                    publicCover(data.poster, SITE),
                ));
            },
            play: async (request) => {
                const raw = itemId(request);
                const direct = raw.startsWith('direct:');
                const match = raw.replace(/^direct:/, '').match(/^((?:duanju|manju|zhenrenju|shipin)\/(\d+)-[a-zA-Z0-9_-]+)\/([1-9]\d*)$/);
                if (!match) return { parse: 0, url: '' };
                const [, vodId, numericId, ep] = match;
                const { data, eps } = await getDetail(vodId);
                if (!allowed({ title: data.title, description: data.description }) ||
                    !eps.some((item) => Number(item.n) === Number(ep))) {
                    return { parse: 0, url: '' };
                }
                const { url, header } = await fetchPlayback(numericId, ep);
                if (!direct && new URL(url).pathname.toLowerCase().endsWith('.m3u8')) {
                    const local = await proxyHls(url, request, {
                        headers: header,
                        refreshUrl: async () => (await fetchPlayback(numericId, ep)).url,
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
                let pagecount = page;
                $('a[href*="page="]').each((_i, n) => {
                    const value = httpUrl($(n).attr('href'), SITE);
                    if (!value) return;
                    const p = Number(new URL(value).searchParams.get('page'));
                    if (Number.isSafeInteger(p) && p > 0) pagecount = Math.max(pagecount, p);
                });
                return { page, pagecount, list: parseCards($) };
            },
        }).api(fastify);
    },
};
