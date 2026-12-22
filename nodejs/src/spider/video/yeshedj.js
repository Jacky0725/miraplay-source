import * as cheerio from 'cheerio';
import { isIP } from 'net';
import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, inlineJson, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '夜社短剧', ENTRY = 'https://ysurl.win/755WwN';
const CHANNELS = [['13', 'AI短剧'], ['36', '短剧']];

export function decodeYeshe(text) {
    const encoded = String(text).match(/var\s+a\s*=\s*"([A-Za-z0-9+/=]+)"/)?.[1];
    if (!encoded) return String(text);
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    try { const value = JSON.parse(decoded); return typeof value === 'string' ? value : decoded; }
    catch { return decoded; }
}

export default {
    meta: { key: 'yeshedj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async fastify => {
        let site, expires = 0, pending;
        async function origin() {
            if (site && expires > Date.now()) return site;
            pending ??= (async () => {
                const response = await fetchSource(NAME, ENTRY, { responseType: 'text', maxRedirects: 5 });
                const final = new URL(response.request?.res?.responseUrl || ENTRY);
                if (final.protocol !== 'https:' || final.origin === new URL(ENTRY).origin || isIP(final.hostname) ||
                    !final.hostname.includes('.') || final.hostname === 'localhost' || final.username || final.password) {
                    throw sourceError(NAME, '官方入口没有返回有效站点');
                }
                const html = decodeYeshe(response.data);
                if (!/\/play\/\d+\/\d+\/\d+\.html/.test(html)) throw sourceError(NAME, '官方入口页面结构已变化');
                site = final.origin; expires = Date.now() + 60 * 60 * 1000;
                return site;
            })().finally(() => { pending = null; });
            return pending;
        }
        async function read(path) {
            const base = await origin();
            const response = await fetchSource(NAME, base + path, { responseType: 'text', maxRedirects: 0, headers: { Referer: base + '/' } });
            const text = decodeYeshe(response.data);
            if (!/<html|<a\b/i.test(text)) throw sourceError(NAME, '站点页面无效');
            return { text, $: cheerio.load(text), base };
        }
        async function catalog(path, page) {
            const { $, base } = await read(path), list = [], seen = new Set();
            $('a[href][title]').each((_i, node) => {
                const link = $(node), id = link.attr('href')?.match(/^\/play\/(\d+)\/\d+\/\d+\.html$/)?.[1];
                const item = { title: link.attr('title') };
                if (!id || seen.has(id) || !allowed(item)) return;
                seen.add(id);
                list.push({ vod_id: id, vod_name: item.title, vod_pic: httpUrl(link.find('img').attr('data-src') || link.find('img').attr('src'), base),
                    vod_remarks: link.find('.time').text().trim() });
            });
            let pages = page;
            $('a[href]').each((_i, n) => { const m = $(n).attr('href')?.match(/\/page\/(\d+)\.html$/); if (m) pages = Math.max(pages, Number(m[1])); });
            return { page, pagecount: pages, list };
        }
        async function getDetail(id, episode = '1') {
            const page = await read(`/play/${id}/1/${episode}.html`);
            const config = inlineJson(page.text, 'player_aaaa');
            if (!config?.vod_data) throw sourceError(NAME, '无法读取当前剧集播放器数据');
            const metadata = { title: config.vod_data.vod_name, description: config.vod_data.vod_content, tags: config.vod_data.vod_class };
            const episodes = new Set();
            page.$('a[href]').each((_i, node) => {
                const match = page.$(node).attr('href')?.match(/^\/play\/(\d+)\/1\/([1-9]\d*)\.html$/);
                if (match?.[1] === id && Number.isSafeInteger(Number(match[2]))) episodes.add(Number(match[2]));
            });
            // A real player configuration establishes this page's episode only.
            if (config.url) episodes.add(Number(episode));
            return { ...page, config, metadata, episodes: [...episodes].sort((a, b) => a - b) };
        }
        await registerSource({ key: 'yeshedj', name: NAME }, {
            home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await catalog('/type/13.html', 1)) }),
            category: request => CHANNELS.some(([id]) => id === itemId(request)) ? catalog(`/filter/${itemId(request)}/page/${pageNumber(request)}.html`, pageNumber(request)) : { list: [], page: 1, pagecount: 1 },
            search: request => {
                const q = String(request.body?.wd || '').trim(), page = pageNumber(request);
                return allowedAdultMetadata(q) ? catalog(`/vod/search/wd/${encodeURIComponent(q)}${page > 1 ? `/page/${page}` : ''}.html`, page) : { list: [], page, pagecount: 1 };
            },
            detail: async request => {
                const id = itemId(request);
                if (!/^\d+$/.test(id)) return { list: [] };
                const data = await getDetail(id);
                return detailResult(NAME, id, data.metadata, data.episodes.map(ep => ({ id: `${id}/${ep}`, title: `第${ep}集` })), httpUrl(data.config.vod_data.vod_pic, data.base));
            },
            play: async request => {
                const match = itemId(request).match(/^(\d+)\/([1-9]\d*)$/);
                if (!match) return { parse: 0, url: '' };
                const data = await getDetail(match[1], match[2]);
                if (!allowed(data.metadata)) return { parse: 0, url: '' };
                let value = String(data.config.url || '');
                try {
                    if (Number(data.config.encrypt) === 1) value = decodeURIComponent(value);
                    if (Number(data.config.encrypt) === 2) value = decodeURIComponent(Buffer.from(value, 'base64').toString('utf8'));
                } catch { throw sourceError(NAME, '播放器地址编码无效'); }
                const url = httpUrl(value, data.base);
                if (!url || !/\.(?:m3u8|mp4)$/i.test(new URL(url).pathname)) throw sourceError(NAME, '原站未提供可直连的授权播放地址');
                return { parse: 0, url, header: { Referer: data.base + '/', 'User-Agent': UA } };
            },
        }).api(fastify);
    },
};
