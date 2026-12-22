import { randomUUID } from 'crypto';
import { allowedAdultMetadata } from './content-filter.js';
import { allowed, detailResult, fetchSource, httpUrl, itemId, pageNumber, registerSource, sourceError, UA } from './source-utils.js';

const NAME = '禁果短剧', SITE = 'https://jinguoduanju.app';
const CHANNELS = [['latest', '最新'], ['heat', '热度'], ['nav_2', '全部短剧'], ['nav_7', '原创精品'], ['nav_3', '单体作品'], ['nav_6', '动漫改编'], ['nav_5', '影视改编']];

export default {
    meta: { key: 'jinguodj', name: NAME, type: 3, searchable: 1, quickSearch: 1 },
    api: async (fastify) => {
        let session, pending;
        let device;
        async function deviceId() {
            if (device) return device;
            const key = '/settings/jinguodj-device';
            try { device = await fastify.db?.getData(key); } catch { /* First use on this installation. */ }
            if (!/^[a-f0-9]{32}$/.test(device || '')) {
                device = randomUUID().replaceAll('-', '');
                // Keep the same guest identity across app restarts; do not rotate it to evade limits.
                if (fastify.db) await fastify.db.push(key, device);
            }
            return device;
        }
        async function token() {
            if (session?.expires > Date.now()) return session.token;
            pending ??= (async () => {
                const { data } = await fetchSource(NAME, `${SITE}/api/v1/auth/device`, {
                    method: 'POST', maxRedirects: 0,
                    data: { deviceId: `h5:${await deviceId()}`, channelCode: '', attributionToken: '' },
                });
                if (!data?.token) throw sourceError(NAME, '无法建立网站游客会话');
                session = { token: data.token, expires: Date.now() + 30 * 60 * 1000 };
                return data.token;
            })().finally(() => { pending = null; });
            return pending;
        }
        async function api(path, params) {
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const { data } = await fetchSource(NAME, `${SITE}/api/v1${path}`, { params, maxRedirects: 0,
                        headers: { Authorization: `Bearer ${await token()}`, Referer: SITE + '/' } });
                    if (!data || typeof data !== 'object') throw sourceError(NAME, '接口返回格式已变化');
                    return data;
                } catch (error) {
                    if (attempt || error.statusCode !== 401) throw error;
                    session = null;
                }
            }
        }
        const valid = (id) => /^[a-zA-Z0-9_-]{1,100}$/.test(id);
        const card = (item) => allowed(item) && valid(String(item.id || '')) ? {
            vod_id: String(item.id), vod_name: String(item.title || ''),
            vod_pic: httpUrl(item.coverUrl || item.cover, SITE), vod_remarks: String(item.episodeCount || '') + '集',
        } : null;
        async function list(id, page, keyword = '') {
            const params = { sort: id === 'heat' ? 'heat' : 'latest' };
            if (id.startsWith('nav_')) params.navigationId = id.slice(4);
            const data = await api('/dramas', params);
            if (!Array.isArray(data)) throw sourceError(NAME, '目录数据格式已变化');
            const items = data.filter(allowed).filter(x => !keyword || String(x.title || '').includes(keyword));
            return { page, pagecount: Math.max(1, Math.ceil(items.length / 24)), list: items.slice((page - 1) * 24, page * 24).map(card).filter(Boolean) };
        }
        async function getDetail(id) {
            const data = await api(`/dramas/${encodeURIComponent(id)}`);
            if (!data.drama || !Array.isArray(data.episodes)) throw sourceError(NAME, '详情数据格式已变化');
            return data;
        }
        const source = registerSource({ key: 'jinguodj', name: NAME }, {
            home: async () => ({ class: CHANNELS.map(([type_id, type_name]) => ({ type_id, type_name })), ...(await list('latest', 1)) }),
            category: request => CHANNELS.some(([id]) => id === itemId(request)) ? list(itemId(request), pageNumber(request)) : { list: [], page: 1, pagecount: 1 },
            search: request => {
                const keyword = String(request.body?.wd || '').trim();
                return allowedAdultMetadata(keyword) ? list('latest', pageNumber(request), keyword) : { list: [], page: 1, pagecount: 1 };
            },
            detail: async request => {
                const id = itemId(request);
                if (!valid(id)) return { list: [] };
                const data = await getDetail(id);
                return detailResult(NAME, id, data.drama, data.episodes.filter(ep => valid(String(ep.id || ''))).map(ep => ({
                    id: `${id}/${ep.id}`, title: ep.title || `第${ep.number}集`,
                })), httpUrl(data.drama.coverUrl || data.drama.cover, SITE));
            },
            play: async request => {
                const [id, episodeId, extra] = itemId(request).split('/');
                if (extra || !valid(id || '') || !valid(episodeId || '')) return { parse: 0, url: '' };
                const data = await getDetail(id);
                const ep = data.episodes.find(x => String(x.id) === episodeId);
                if (!allowed(data.drama) || !ep || !allowedAdultMetadata(ep.title || '正片')) return { parse: 0, url: '' };
                const media = await api(`/episodes/${episodeId}/play`);
                const url = httpUrl(media.videoUrl, SITE);
                if (!url) throw sourceError(NAME, '未返回授权地址，请在网站检查该集观看权限', 403);
                return { parse: 0, url, header: { Referer: SITE + '/', 'User-Agent': UA } };
            },
        });
        await source.api(fastify);
    },
};
