import * as cheerio from 'cheerio';
import { request51, HUB51_SITE as SITE } from '../../settings/hub51-credentials.js';
import { publicCover } from './cover-url.js';
import { allowed, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';
import { allowedAdultMetadata, cleanEpisodeTitle } from './content-filter.js';

const CHANNELS = [
    ['recommend', '推荐', 'ai-duanju', 'latest'], ['module:1', '本周精选', 'ai-duanju', 'hot_window'],
    ['module:4', '本周更新', 'ai-duanju', 'latest'], ['module:2', '51原创', '51-yuanchuang', 'latest'],
    ['module:3', 'AI短剧', 'ai-duanju', 'latest'], ['module:6', 'AI魔改', 'ai-mogai', 'latest'],
    ['explore', '分类', 'ai-duanju', 'latest'],
];
function card(item) {
    if (!allowed(item) || !/^\d+$/.test(String(item.id || ''))) return null;
    return { vod_id: String(item.id), vod_name: String(item.title || ''),
        vod_pic: publicCover(item.cover, SITE),
        vod_remarks: `${item.is_finished ? '全' : '更新至'}${Number(item.episode_count || item.total_episodes) || 0}集` };
}
async function catalog(id, page) {
    const channel = CHANNELS.find(([key]) => key === id);
    if (!channel) return { page, pagecount: 1, list: [] };
    const data = await request51(`/api/videos/category/${channel[2]}`, { page, size: 20, sort: channel[3] });
    if (!Array.isArray(data.items)) throw sourceError('51短剧', '分类数据格式已变化');
    return { page, pagecount: Math.max(1, Number(data.pagination?.pages) || page), list: data.items.map(card).filter(Boolean) };
}
async function readPage(path) {
    const response = await fetchSource('51短剧', SITE + path, { maxRedirects: 0, headers: { Referer: SITE + '/' } });
    const $ = cheerio.load(response.data);
    if (!$('title').text().includes('51短剧')) throw sourceError('51短剧', '站点页面无效');
    return $;
}
async function drama(id, ep = 1) {
    const $ = await readPage(`/video/${id}/${ep > 1 ? `ep-${ep}/` : ''}`);
    let data;
    try { data = JSON.parse($('#videoInitialData').text()); } catch { throw sourceError('51短剧', '无法读取剧集数据'); }
    if (String(data.id) !== id) throw sourceError('51短剧', '剧集编号不匹配');
    const episodes = new Set();
    $('a[data-ep-id]').each((_i, node) => {
        const link = $(node);
        const n = Number(link.attr('data-ep-id'));
        const href = httpUrl(link.attr('href'), SITE);
        if (Number.isSafeInteger(n) && n > 0 && new URL(href || SITE).origin === SITE &&
            new URL(href || SITE).pathname === `/video/${id}/${n > 1 ? `ep-${n}/` : ''}`) episodes.add(n);
    });
    return { data, episodes: [...episodes].sort((a, b) => a - b) };
}
async function detail(request) {
    const id = itemId(request);
    if (!/^\d+$/.test(id)) return { list: [] };
    const { data, episodes } = await drama(id);
    if (!allowed(data)) return { list: [] };
    return { list: [{ vod_id: id, vod_name: data.title, vod_pic: publicCover(data.coverSrc || data.posterSrc, SITE),
        vod_content: String(data.description || ''), vod_remarks: `共${episodes.length}集`, vod_play_from: '51短剧',
        // The new protocol selects episodes by number, not the legacy episode database ID.
        vod_play_url: episodes.map(n => `${cleanEpisodeTitle('', `第${n}集`)}$web:${id}/${n}`).join('#') }] };
}
async function play(request) {
    const match = itemId(request).match(/^web:(\d+)\/([1-9]\d*)$/);
    if (!match) throw sourceError('51短剧', '旧选集已失效，请刷新详情后重选', 400);
    const [, id, ep] = match;
    const { data, episodes } = await drama(id, Number(ep));
    if (!allowed(data) || !episodes.includes(Number(ep))) return { parse: 0, url: '' };
    const media = await request51(`/api/videos/${id}/play`, { ep, page_texts: 0, playback_shell: 1 });
    if (Number(media.ep_num) !== Number(ep)) throw sourceError('51短剧', '返回的集号不匹配');
    const url = httpUrl(media.video_url);
    if (!url) throw sourceError('51短剧', '未返回授权播放地址', 403);
    const cdn = media.video_cdn_header || {};
    return { parse: 0, url, header: { Referer: SITE + '/', 'User-Agent': UA,
        ...(cdn.m3u8Enabled && cdn.authKey && cdn.authValue ? { [cdn.authKey]: cdn.authValue } : {}),
    } };
}
async function search(request) {
    const page = pageNumber(request), keyword = String(request.body?.wd || '').trim();
    if (!allowedAdultMetadata(keyword)) return { page, pagecount: 1, list: [] };
    const $ = await readPage(`/search/?${new URLSearchParams({ keyword, page })}`);
    const list = [], seen = new Set();
    $('.hg-list-page .hg-drama-card').each((_i, node) => {
        const block = $(node), link = block.find('a[href^="/video/"]').first();
        const id = link.attr('href')?.match(/^\/video\/(\d+)\/$/)?.[1];
        const item = { id, title: block.find('.hg-drama-card__title').text().trim(),
            description: block.find('.hg-drama-card__desc').text().trim(),
            tags: block.find('.hg-drama-card__tags a').map((_j, tag) => $(tag).text().trim()).get() };
        if (!id || seen.has(id) || !allowed(item)) return;
        seen.add(id);
        list.push({ vod_id: id, vod_name: item.title, vod_pic: publicCover(block.find('img').attr('data-src') || block.find('img').attr('src'), SITE),
            vod_remarks: block.find('.hg-drama-card__episode').text().trim() });
    });
    let pages = page;
    $('[data-pages]').each((_i, n) => { pages = Math.max(pages, Number($(n).attr('data-pages')) || 0); });
    $('a[href]').each((_i, n) => {
        const value = httpUrl($(n).attr('href'), SITE);
        if (!value) return;
        const url = new URL(value);
        if (url.origin === SITE && url.pathname.startsWith('/search/')) pages = Math.max(pages, Number(url.searchParams.get('page')) || 0);
    });
    return { page, pagecount: pages, list };
}
export default registerSource({ key: 'hub51', name: '51短剧' }, {
    home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await catalog('recommend', 1)) }),
    category: request => catalog(itemId(request), pageNumber(request)), detail, play, search,
});
