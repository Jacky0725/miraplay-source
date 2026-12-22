import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, paged, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '绿果短剧', SITE = 'https://www.lvguodj.com';
const CHANNELS = [['all', '全部'], ['魔创', '魔创'], ['魔改', '魔改'], ['午夜', '午夜'], ['漫剧', '漫剧']];
export default {
    meta: { key: 'lvguodj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async fastify => {
        let age, pending;
        async function api(path, options = {}) {
            const { data } = await fetchSource(NAME, `${SITE}/api/v1${path}`, options);
            if (!data || typeof data !== 'object') throw sourceError(NAME, '接口返回格式已变化');
            if (data.error) throw sourceError(NAME, '网站要求登录、会员或解锁该集，请在原站检查权限', 403);
            return data;
        }
        async function ageToken() {
            if (age?.expires > Date.now()) return age.token;
            pending ??= (async () => {
                const result = await api('/age/confirm', { method: 'POST', data: {} });
                if (!result.data?.token) throw sourceError(NAME, '年龄确认未成功', 403);
                age = { token: result.data.token, expires: Date.now() + Math.min(3600, Math.max(0, Number(result.data.expires_in) || 0)) * 1000 };
                return age.token;
            })().finally(() => { pending = null; });
            return pending;
        }
        const card = item => allowed(item) && /^\d+$/.test(String(item.id)) ? {
            vod_id: String(item.id), vod_name: String(item.title || ''), vod_pic: httpUrl(item.cover_url, SITE), vod_remarks: `共${Number(item.episode_count) || 0}集`,
        } : null;
        async function list(id, page, q = '') {
            const result = await api('/dramas', { params: { page, limit: 20, sort: 'hot', ...(id === 'all' ? {} : { category: id }), ...(q ? { q } : {}) } });
            if (!Array.isArray(result.data)) throw sourceError(NAME, '目录数据格式已变化');
            return paged(result.data.map(card).filter(Boolean), page, result.total, 20);
        }
        async function getDetail(id) {
            const result = await api(`/dramas/${id}`);
            if (!result.data || String(result.data.id) !== id || !Array.isArray(result.data.episodes)) throw sourceError(NAME, '详情数据格式已变化');
            return result.data;
        }
        await registerSource({ key: 'lvguodj', name: NAME }, {
            home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await list('all', 1)) }),
            category: request => CHANNELS.some(([id]) => id === itemId(request)) ? list(itemId(request), pageNumber(request)) : { list: [], page: 1, pagecount: 1 },
            search: request => { const q = String(request.body?.wd || '').trim(); return allowedAdultMetadata(q) ? list('all', pageNumber(request), q) : { list: [], page: 1, pagecount: 1 }; },
            detail: async request => {
                const id = itemId(request);
                if (!/^\d+$/.test(id)) return { list: [] };
                const data = await getDetail(id);
                return detailResult(NAME, id, data, [...data.episodes].filter(ep => /^\d+$/.test(String(ep.id))).sort((a, b) => a.episode_number - b.episode_number).map(ep => ({
                    id: `${id}/${ep.id}`, title: ep.title || `第${ep.episode_number}集`,
                })), httpUrl(data.cover_url, SITE));
            },
            play: async request => {
                const match = itemId(request).match(/^(\d+)\/(\d+)$/);
                if (!match) return { parse: 0, url: '' };
                const [, id, eid] = match, data = await getDetail(id);
                const ep = data.episodes.find(x => String(x.id) === eid);
                if (!allowed(data) || !ep || !allowedAdultMetadata(ep.title || '正片')) return { parse: 0, url: '' };
                const media = await api(`/dramas/${id}/episodes/${eid}/play-url`, { maxRedirects: 0, headers: { 'X-Age-Token': await ageToken(), Referer: SITE + '/' } });
                const url = httpUrl(media.data?.url, SITE);
                if (!url) throw sourceError(NAME, '未返回授权播放地址', 403);
                return { parse: 0, url, header: { Referer: SITE + '/', 'User-Agent': UA } };
            },
        }).api(fastify);
    },
};
