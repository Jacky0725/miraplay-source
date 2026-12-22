import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '狂飙短剧', SITE = 'https://ai.dramarush.tv';
const ID = /^[a-zA-Z0-9_-]{1,100}$/;
async function api(procedure, input) {
    const { data } = await fetchSource(NAME, `${SITE}/api/trpc/${procedure}`, {
        params: { input: JSON.stringify({ json: input }) }, headers: { Referer: SITE + '/en/webpc' },
    });
    if (data?.error) throw sourceError(NAME, '网站未授权当前请求', 403);
    const result = data?.result?.data?.json;
    if (!result || typeof result !== 'object') throw sourceError(NAME, '接口格式已变化');
    return result;
}
export default {
    meta: { key: 'kuangbiaodj', name: NAME, type: 3, searchable: 0, quickSearch: 0 },
    api: async fastify => {
        const cursors = new Map();
        async function catalog(page) {
            const previous = page > 1 ? cursors.get(page) : null;
            if (page > 1 && (!previous || previous.expires <= Date.now())) throw sourceError(NAME, '分页游标已过期，请从第一页刷新', 400);
            const data = await api('feed.browse', { limit: 12, contentKind: 'SHORT_DRAMA', ...(previous ? { cursor: previous.value } : {}) });
            if (!Array.isArray(data.items)) throw sourceError(NAME, '目录数据格式已变化');
            const list = data.items.map(x => x.drama).filter(x => x && allowed(x) && ID.test(String(x.id))).map(x => ({
                vod_id: String(x.id), vod_name: String(x.title || ''), vod_pic: httpUrl(x.cover || x.verticalPoster || x.poster, SITE),
                vod_remarks: `更新至${Number(x.updatedCount || x.totalEpisodes) || 0}集`,
            }));
            if (data.nextCursor) cursors.set(page + 1, { value: data.nextCursor, expires: Date.now() + 5 * 60 * 1000 });
            else cursors.delete(page + 1);
            for (const [key, value] of cursors) if (value.expires <= Date.now() || cursors.size > 100) cursors.delete(key);
            return { page, pagecount: page + (data.nextCursor ? 1 : 0), list };
        }
        async function watch(id, number) {
            const result = await api('episode.watch', { dramaId: id, index: number });
            const item = result.drama;
            if (!item || String(item.id) !== id || !Array.isArray(result.episodes)) throw sourceError(NAME, '剧集响应格式已变化');
            return result;
        }
        function episodes(data) {
            return data.episodes.filter(ep => ID.test(String(ep.id || ''))).map(ep => ({
                ...ep, number: Number(ep.index),
            })).filter(ep => Number.isSafeInteger(ep.number) && ep.number > 0);
        }
        await registerSource({ key: 'kuangbiaodj', name: NAME, searchable: 0, quickSearch: 0 }, {
            home: async () => ({ class: [{ type_id: 'short', type_name: '短剧' }], ...(await catalog(1)) }),
            category: request => itemId(request) === 'short' ? catalog(pageNumber(request)) : { list: [], page: 1, pagecount: 1 },
            search: async request => ({ page: pageNumber(request), pagecount: 1, list: [] }),
            detail: async request => {
                const id = itemId(request);
                if (!ID.test(id)) return { list: [] };
                const data = await watch(id, 1);
                return detailResult(NAME, id, data.drama, episodes(data).map(ep => ({ id: `${id}/${ep.number}`, title: ep.title || `第${ep.number}集` })), httpUrl(data.drama.cover || data.drama.verticalPoster, SITE));
            },
            play: async request => {
                const [id, number, extra] = itemId(request).split('/');
                if (extra || !ID.test(id || '') || !/^[1-9]\d*$/.test(number || '') || !Number.isSafeInteger(Number(number))) return { parse: 0, url: '' };
                const data = await watch(id, Number(number));
                const ep = episodes(data).find(x => x.number === Number(number));
                if (!allowed(data.drama) || !ep || !allowedAdultMetadata(ep.title || '正片')) return { parse: 0, url: '' };
                const current = data.episode;
                if (!current || String(current.id) !== String(ep.id) || Number(current.index) !== Number(number)) throw sourceError(NAME, '返回的选集不匹配');
                if (current.locked || data.requiresAdultConfirm) throw sourceError(NAME, '该集需要在原站确认年龄、登录或解锁', 403);
                // Only use an address issued for this request. Never synthesize CDN paths or use trailerUrl.
                const url = httpUrl(current.hlsUrl, SITE);
                if (current.playbackSession) throw sourceError(NAME, '该集要求网站专用播放会话，请在原站观看', 403);
                if (!url) throw sourceError(NAME, '网站未返回当前集的授权媒体地址，可能需要登录或播放会话', 403);
                return { parse: 0, url, header: { Referer: SITE + '/en/webpc', 'User-Agent': UA } };
            },
        }).api(fastify);
    },
};
