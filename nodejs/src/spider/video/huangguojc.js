import * as cheerio from 'cheerio';
import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '黄果短剧场', SITE = 'https://huangguo.video';
const CHANNELS = [['1', '音乐剧'], ['2', '短片'], ['3', '连续剧'], ['4', '片段']];
const HEADERS = { Referer: SITE + '/', 'User-Agent': UA, Cookie: 'hg_age=1' };
const ID = /^(video|series):([a-zA-Z0-9_-]{1,100})$/;
async function read(path) {
    const response = await fetchSource(NAME, SITE + path, { headers: HEADERS, maxRedirects: 0, responseType: 'text' });
    const $ = cheerio.load(response.data);
    if (!$('title').length || /just a moment|access denied/i.test($('title').text())) throw sourceError(NAME, '站点返回了验证页面');
    return $;
}
function metadata($) {
    return { title: $('h1').first().text().trim() || $('meta[property="og:title"]').attr('content') || '',
        description: $('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content') || '',
        tags: $('[rel="tag"]').map((_i, node) => $(node).text().trim()).get() };
}
function episodes($, rootId) {
    const list = [], seen = new Set();
    const selector = rootId.startsWith('series:') ? 'a.ep-chip[href], main a.group[href]' : 'a.ep-chip[href]';
    $(selector).each((_i, node) => {
        const link = $(node), id = link.attr('href')?.match(/^\/video\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
        if (!id || seen.has(id) || link.closest('.related, [data-related]').length) return;
        seen.add(id);
        const title = link.find('.font-display').first().text().trim() || link.text().trim();
        list.push({ id: `${rootId}|${id}`, title: title || `第${list.length + 1}集` });
    });
    if (!list.length && rootId.startsWith('video:')) list.push({ id: `${rootId}|${rootId.slice(6)}`, title: '正片' });
    return list;
}
async function getDetail(id) {
    const match = id.match(ID);
    if (!match) return null;
    const $ = await read(`/${match[1]}/${match[2]}`);
    return { $, item: metadata($), episodes: episodes($, id) };
}
async function catalog(path, page) {
    const $ = await read(path), list = [], seen = new Set();
    $('article.video-card, article.search-content-card').each((_i, node) => {
        const block = $(node), href = block.find('a[href]').first().attr('href') || '';
        const match = href.match(/^\/(video|series)\/([a-zA-Z0-9_-]+)\/?$/);
        const image = block.find('img').first();
        const item = { title: image.attr('alt') || block.find('.font-display').first().text().trim(),
            description: block.find('.description, [data-description]').text().trim() };
        if (!match || !allowed(item)) return;
        const id = `${match[1]}:${match[2]}`;
        if (seen.has(id)) return;
        seen.add(id);
        list.push({ vod_id: id, vod_name: item.title, vod_pic: httpUrl(image.attr('data-src') || image.attr('src'), SITE), vod_remarks: '' });
    });
    let pages = page;
    $('a[href]').each((_i, node) => {
        const href = httpUrl($(node).attr('href'), SITE);
        if (!href) return;
        const url = new URL(href), value = Number(url.searchParams.get('page'));
        if (url.origin === SITE && (url.pathname === '/videos' || url.pathname === '/search')) pages = Math.max(pages, value || 0);
    });
    return { page, pagecount: pages, list };
}
export default registerSource({ key: 'huangguojc', name: NAME }, {
    home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await catalog('/videos?category=3', 1)) }),
    category: request => CHANNELS.some(([id]) => id === itemId(request)) ? catalog(`/videos?${new URLSearchParams({ category: itemId(request), page: pageNumber(request) })}`, pageNumber(request)) : { list: [], page: 1, pagecount: 1 },
    search: request => {
        const q = String(request.body?.wd || '').trim(), page = pageNumber(request);
        return allowedAdultMetadata(q) ? catalog(`/search?${new URLSearchParams({ q, page })}`, page) : { list: [], page, pagecount: 1 };
    },
    detail: async request => {
        const id = itemId(request), data = await getDetail(id);
        if (!data) return { list: [] };
        return detailResult(NAME, id, data.item, data.episodes, httpUrl(data.$('meta[property="og:image"]').attr('content'), SITE));
    },
    play: async request => {
        const [id, eid, extra] = itemId(request).split('|');
        if (extra || !ID.test(id || '') || !/^[a-zA-Z0-9_-]{1,100}$/.test(eid || '')) return { parse: 0, url: '' };
        const root = await getDetail(id);
        const ep = root?.episodes.find(x => x.id === `${id}|${eid}`);
        if (!root || !allowed(root.item) || !ep || !allowedAdultMetadata(ep.title)) return { parse: 0, url: '' };
        const $ = id === `video:${eid}` ? root.$ : await read(`/video/${eid}`);
        if (!allowed(metadata($))) return { parse: 0, url: '' };
        const url = httpUrl($('[data-hls]').first().attr('data-hls'), SITE);
        if (!url) throw sourceError(NAME, '原站未返回授权播放地址', 403);
        return { parse: 0, url, header: HEADERS };
    },
});
