import { fetchSource, sourceError } from '../spider/video/source-utils.js';

// The official 51hub.com entry now redirects to this web application.
export const HUB51_SITE = 'https://51djweb.com';
const DB_PATH = '/settings/hub51';
let database;
export function use51Database(db) { database = db; }
export async function saved51Session() {
    if (!database) return null;
    try { return await database.getData(DB_PATH); } catch { return null; }
}
export async function request51(path, params = {}, token = undefined) {
    if (!/^\/api\/(?:videos\/\d+\/play|videos\/category\/(?:ai-duanju|51-yuanchuang|ai-mogai)|account\/loginByPassword)$/.test(path)) {
        throw sourceError('51短剧', '无效的接口路径', 400);
    }
    const session = token === undefined ? await saved51Session() : null;
    const accessToken = token === undefined ? session?.token : token;
    const login = path === '/api/account/loginByPassword';
    const response = await fetchSource('51短剧', `${HUB51_SITE}${path}`, {
        method: login ? 'POST' : 'GET', maxRedirects: 0,
        ...(login ? { data: params } : { params }),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json',
            Origin: HUB51_SITE, Referer: `${HUB51_SITE}/`,
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
    });
    const body = response.data;
    if (Number(body?.status) !== 1 && Number(body?.code) !== 200) {
        const code = Number(body?.code);
        throw sourceError('51短剧', [110, 401, 403].includes(code) ? '登录已失效或没有观看权限，请在配置中心重新登录' :
            String(body?.msg || '接口未返回有效数据'), [110, 401, 403].includes(code) ? 403 : 502);
    }
    return body.data || {};
}
export async function login51(username, password) {
    if (!database) throw new Error('本机配置存储尚未初始化');
    const account = String(username || '').trim();
    if (!account || !password) throw new Error('请输入用户名和密码');
    const data = await request51('/api/account/loginByPassword', { username: account, password: String(password) }, '');
    if (typeof data.token !== 'string' || !data.token) throw new Error('网站没有返回登录令牌');
    await database.push(DB_PATH, { username: account, token: data.token, password: String(password) });
    return { username: account };
}
export async function logout51() {
    if (!database) return;
    try { await database.delete(DB_PATH); } catch { /* already signed out */ }
}
