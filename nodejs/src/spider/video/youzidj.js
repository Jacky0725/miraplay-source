import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '柚子短剧';
const SITE = 'https://youzidj.com';
const CHANNELS = [
    ['dramas', 'AI短剧'],
    ['ai-face-swap', 'AI换脸'],
    ['ai-adult', 'AI成人'],
];
const WORK_ID = /^(?:dramas|ai-face-swap|ai-adult)\/[a-zA-Z0-9_-]+$/;
const EP_ID = /^(?:dramas\/[a-zA-Z0-9_-]+\/season-\d+\/episode-\d+|(?:ai-face-swap|ai-adult)\/[a-zA-Z0-9_-]+)$/;

function parseCookiePairs(headers) {
    const raw = headers?.['set-cookie'];
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return list.map((item) => String(item).split(';')[0].trim()).filter((pair) => pair.includes('='));
}

function mergeCookies(...groups) {
    const map = new Map();
    for (const group of groups) {
        const pairs = Array.isArray(group) ? group : String(group || '').split(/;\s*/).filter(Boolean);
        for (const pair of pairs) {
            const idx = pair.indexOf('=');
            if (idx > 0) map.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
        }
    }
    return [...map].map(([k, v]) => `${k}=${v}`).join('; ');
}

function parseCards($) {
    const list = [];
    const seen = new Set();
    $('article').each((_i, node) => {
        const block = $(node);
        const link = block.find('a.home-drama-card-link[href], a[href]').first();
        const href = httpUrl(link.attr('href'), SITE);
        if (!href) return;
        const parsed = new URL(href);
        if (parsed.origin !== SITE) return;
        const id = parsed.pathname.replace(/^\/|\/$/g, '');
        if (!WORK_ID.test(id) || seen.has(id)) return;
        const title = (link.attr('aria-label') || '').replace(/^查看详情[：:]/, '').trim()
            || block.find('h2, h3').first().text().trim()
            || link.text().trim();
        const tags = block.find('a[href*="/tags/"]').map((_j, tag) => $(tag).text().trim()).get();
        if (!title || !allowed({ title, tags })) return;
        seen.add(id);
        list.push({
            vod_id: id,
            vod_name: title,
            vod_pic: httpUrl(block.find('img').first().attr('src'), SITE),
            vod_remarks: tags.slice(0, 2).join(' · '),
        });
    });
    return list;
}

function maxPage($, current) {
    let max = current;
    $('a[href*="/page/"], a[href*="page="]').each((_i, node) => {
        const href = httpUrl($(node).attr('href'), SITE);
        if (!href) return;
        const parsed = new URL(href);
        if (parsed.origin !== SITE) return;
        const num = Number(parsed.pathname.match(/\/page\/(\d+)\/?$/)?.[1] || parsed.searchParams.get('page'));
        if (Number.isSafeInteger(num) && num > 0) max = Math.max(max, num);
    });
    return max;
}

export default {
    meta: { key: 'youzidj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        let guestCookie = '';
        let guestPending = null;

        async function bootstrapGuest(force = false) {
            if (guestCookie && !force) return guestCookie;
            if (!guestPending || force) {
                guestPending = (async () => {
                    const response = await fetchSource(NAME, `${SITE}/api/account/bootstrap`, {
                        method: 'POST',
                        data: {},
                        maxRedirects: 0,
                        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Origin: SITE, Referer: `${SITE}/` },
                    });
                    const pairs = parseCookiePairs(response.headers);
                    const cookie = mergeCookies(pairs);
                    if (!pairs.some((pair) => pair.startsWith('eden_account='))) {
                        throw sourceError(NAME, '无法建立游客播放会话', 403);
                    }
                    guestCookie = cookie;
                    return guestCookie;
                })().finally(() => { guestPending = null; });
            }
            return guestPending;
        }

        async function catalog(id, page) {
            const path = page > 1 ? `/${id}/page/${page}/` : `/${id}/`;
            const response = await fetchSource(NAME, `${SITE}${path}`, {
                maxRedirects: 0,
                responseType: 'text',
                headers: { Referer: `${SITE}/`, Accept: 'text/html' },
            });
            const $ = cheerio.load(response.data);
            return { page, pagecount: maxPage($, page), list: parseCards($) };
        }

        await registerSource({ key: 'youzidj', name: NAME }, {
            home: async () => ({
                class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })),
                ...(await catalog('dramas', 1)),
            }),
            category: (request) => {
                const id = itemId(request);
                return CHANNELS.some(([key]) => key === id)
                    ? catalog(id, pageNumber(request))
                    : { page: 1, pagecount: 1, list: [] };
            },
            detail: async (request) => {
                const id = itemId(request);
                if (!WORK_ID.test(id)) return { list: [] };
                const response = await fetchSource(NAME, `${SITE}/${id}/`, {
                    maxRedirects: 0,
                    responseType: 'text',
                    headers: { Referer: `${SITE}/`, Accept: 'text/html' },
                });
                const $ = cheerio.load(response.data);
                const title = $('h1').first().text().trim();
                const description = $('meta[name="description"]').attr('content') || '';
                const cover = httpUrl($('meta[property="og:image"]').attr('content'), SITE);
                const tags = $('a[href*="/tags/"]')
                    .filter((_i, node) => !$(node).closest('article').length)
                    .map((_i, tag) => $(tag).text().trim())
                    .get();
                if (!title) return { list: [] };

                let episodes = [];
                if (id.startsWith('dramas/')) {
                    const epMap = new Map();
                    $('a[href*="/episode-"]').each((_i, node) => {
                        const href = httpUrl($(node).attr('href'), SITE);
                        if (!href) return;
                        const parsed = new URL(href);
                        if (parsed.origin !== SITE) return;
                        const epPath = parsed.pathname.replace(/^\/|\/$/g, '');
                        if (!epPath.startsWith(`${id}/`) || !EP_ID.test(epPath)) return;
                        const text = $(node).text().replace(/\s+/g, ' ').trim();
                        const prev = epMap.get(epPath);
                        if (!prev || prev === '立即观看') {
                            epMap.set(epPath, text || prev || '');
                        }
                    });
                    episodes = [...epMap.entries()].map(([epPath, text], index) => ({
                        id: epPath,
                        title: text && text !== '立即观看' ? text : `第${index + 1}集`,
                    }));
                } else {
                    episodes = [{ id, title: '正片' }];
                }
                return detailResult(NAME, id, { title, description, tags }, episodes, cover);
            },
            play: async (request) => {
                const epPath = itemId(request);
                if (!EP_ID.test(epPath)) return { parse: 0, url: '' };
                const pageUrl = `${SITE}/${epPath}/`;
                const pageResponse = await fetchSource(NAME, pageUrl, {
                    maxRedirects: 0,
                    responseType: 'text',
                    headers: { Referer: `${SITE}/`, Accept: 'text/html' },
                });
                const $ = cheerio.load(pageResponse.data);
                const title = $('h1').first().text().trim() || $('#player').attr('aria-label') || '';
                const description = $('meta[name="description"]').attr('content') || '';
                if (!allowed({ title, description })) return { parse: 0, url: '' };
                const player = $('#player');
                const videoId = String(player.attr('data-video') || '').trim();
                const price = String(player.attr('data-price') || '0').trim();
                if (!/^[a-zA-Z0-9-]+$/.test(videoId)) {
                    throw sourceError(NAME, '未能读取播放视频标识');
                }
                if (price && price !== '0') {
                    throw sourceError(NAME, '该集需要付费或会员权限，请在原站检查', 403);
                }

                let ck = await bootstrapGuest();
                const callPlayback = (cookie) => fetchSource(NAME, `${SITE}/api/playback/${videoId}?mode=native`, {
                    method: 'POST',
                    data: {},
                    maxRedirects: 0,
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        Origin: SITE,
                        Referer: pageUrl,
                        Cookie: cookie,
                    },
                });
                let playResponse;
                try {
                    playResponse = await callPlayback(ck);
                } catch (error) {
                    if (error.statusCode !== 401) throw error;
                    ck = await bootstrapGuest(true);
                    playResponse = await callPlayback(ck);
                }
                const streamUrl = httpUrl(playResponse.data?.url, SITE);
                if (!streamUrl || new URL(streamUrl).origin !== SITE || !new URL(streamUrl).pathname.startsWith('/media/')) {
                    throw sourceError(NAME, '未返回授权播放地址', 403);
                }
                const mergedCookie = mergeCookies(ck, parseCookiePairs(playResponse.headers));
                return {
                    parse: 0,
                    url: streamUrl,
                    header: { Referer: pageUrl, 'User-Agent': UA, Cookie: mergedCookie },
                };
            },
            search: async (request) => {
                const keyword = String(request.body?.wd || '').trim();
                const page = pageNumber(request);
                if (!keyword || !allowedAdultMetadata(keyword)) return { page, pagecount: 1, list: [] };
                const response = await fetchSource(NAME, `${SITE}/search/`, {
                    params: { q: keyword, page },
                    maxRedirects: 0,
                    responseType: 'text',
                    headers: { Referer: `${SITE}/`, Accept: 'text/html' },
                });
                const $ = cheerio.load(response.data);
                return { page, pagecount: maxPage($, page), list: parseCards($) };
            },
        }).api(fastify);
    },
};
