# MiraPlay CatPawOpen 多站点影视源

本仓库提供供 MiraPlay 使用的 CatPawOpen Node.js 多站点聚合源（当前包含 **14 个独立影视源** 与 **1 个配置中心**），同时附带可用于 NAS 自托管的 TVBox HTTP 接口。

## 使用地址

在 MiraPlay 中添加 **CatPawOpen 源**，填写：

`https://jacky0725.github.io/miraplay-source/index.js.md5`

若更新后仍显示旧内容，先在 MiraPlay 应用内清理缓存并重载。

## 当前已接入站点

| 名称 | 标识 (`key`) | 对应站点 / 说明 |
| --- | --- | --- |
| **配置\|中心** | `baseset` | 本机 Webview 配置页，管理 5 个站点账号与“严格筛选”开关。 |
| **橙果短剧** | `chengguodj` | 支持官方线路发现、`dj-`/`web-` 剧集编号、本机 HLS 代理（去水印标签）、原站直连与 **MP4 下载** 线路（临时链接 1 小时有效、文件暂存 10 分钟，需保持应用运行）；支持配置中心登录。 |
| **51短剧** | `hub51` | 已适配 `51djweb.com` 新站接口与 Bearer 登录，封面映射至公开域名 `imgpublic.ycomesc.live`；旧选集须刷新详情；支持配置中心登录。 |
| **香蕉短剧** | `xiangjiao` | `xiangjiaoai.ai`，支持游客会话与账号登录（登录与注册共用同一接口），本机代理兼容 `data:` 内嵌 AES-128 密钥的 HLS 清单（分片直连 CDN，清单/密钥缓存 4 小时）。 |
| **野果短剧** | `yeguodj` | `yeguodj.com`，封面走本机缩略图代理（优先 `imgpublic.ycomesc.live`，失败自动 AES-128-CBC 解码并压缩，已兼容 `pic.biacea.cn` 等域名）；默认本机 HLS 代理（活跃续期与过期重签）+ 原站直连；支持配置中心登录。 |
| **JAVDAY** | `javday` | `javday.app`，公开内容无需登录，支持配置中心可选登录（遇验证码会提示）；在列表、详情与播放三处应用内容筛选。 |
| **黄果短剧** | `huangguodj` | 从官方发布页 `huangguotv.github.io` 发现线路并使用站点公开临时加密播放协议；`pic.hfdqcn.cn` 封面映射至 `imgpublic.ycomesc.live`，默认本机 HLS 代理 + 原站直连。 |
| **黄果短剧场** | `huangguojc` | `huangguo.video` 独立 HTML 结构与真实选集链接。 |
| **禁果短剧** | `jinguodj` | `jinguoduanju.app`，在本机持久化稳定游客设备标识，提供目录、搜索、详情与选集播放。 |
| **绿果短剧** | `lvguodj` | `www.lvguodj.com`，支持目录、搜索、年龄确认与授权播放地址。 |
| **2048成人短剧** | `dj2048` | `mdcmai4.xyz`，`madou.ymkizv84.work` 加密封面经本机 `cover-proxy.js` 解码，按公开解码服务取 HLS；短剧搜索暂未开放（`searchable: 0`）。 |
| **西瓜短剧** | `xiguadj` | `xiguaai.net`，`pic.hfdqcn.cn` 封面映射、本机 HLS 代理 + 原站直连。 |
| **黄果短剧榜** | `huangguotop` | `huangguotop.com`，提供 `AI短剧`、`AI漫剧` 及 `热播榜`/`飙升榜`/`新剧榜`/`好评榜`/`完结榜` 共 7 个分类；`pic.hfdqcn.cn` 封面映射、本机 HLS 代理 + 原站直连。 |
| **91成人短剧** | `crdj91` | `91crdjai.com`，支持 `短剧`/`漫剧`/`真人剧`/`视频` 与搜索，跳过页面广告卡；`pic.hfdqcn.cn` 封面映射、本机 HLS 代理 + 原站直连。 |
| **柚子短剧** | `youzidj` | `youzidj.com`，支持 `AI短剧`/`AI换脸`/`AI成人` 与搜索；自动建立游客会话获取 `/media/...` 清单及配套 Cookie。 |

### 未接入 / 已移除站点
- `8juzi.cc`、`duanju.one` 受 Cloudflare 403 验证拦截，未接入。
- **狂飙短剧**（`kuangbiaodj.js`）与 **夜社短剧**（`yeshedj.js`）已从仓库移除。

## 网络与代理分流提示

西瓜短剧、黄果短剧榜、91成人短剧与黄果短剧的视频解密密钥及分片位于 `tp1.hfdqcn.cn` / `tp2.hfdqcn.cn`。如果设备上的代理工具默认将 `*.cn` 分流为直连（`DIRECT`）导致提示“视频加载失败”，请在代理规则中置顶以下规则（优先于 `.cn` 直连规则）：

```text
DOMAIN-SUFFIX,hfdqcn.cn,PROXY
```

## 配置中心与内容筛选

在 MiraPlay 站点菜单打开 **配置|中心**，点击“配置中心”卡片，可在应用内的本机页面管理以下配置：

- **独立账号管理**：支持 **橙果短剧**、**51短剧**、**香蕉短剧**、**野果短剧**、**JAVDAY** 五个站点的账号登录与退出（各站点互不影响）。按用户要求，凭据与令牌仅明文保存在 MiraPlay 本机数据库中，公开 GitHub 仓库不包含任何个人凭据；清理 MiraPlay 本机数据后需重新登录。
- **严格筛选开关**：默认关闭。开启后，JAVDAY 会额外筛除含“学生”“校园”“制服”等泛化词的条目；关闭后，基础高风险内容筛选仍保持生效。更改后刷新对应影视源即可生效。
- **无广告抓取**：规则只请求剧目与正片播放地址，不请求网站广告列表或运行网页弹窗/贴片广告脚本（若上游直接将广告拼入正片流，规则无法拆分）。

## 本地开发、测试与发布

在 `nodejs` 目录执行：

```sh
npm ci
npm test
npm run build
```

- 推送到 `main` 后，[pages.yml](.github/workflows/pages.yml) 会自动执行 `npm ci`、`npm test`、`npm run build`，并将 `index.js`、`index.js.md5`、`index.config.js`、`index.config.js.md5` 发布到 GitHub Pages（同步更新根目录及 `refresh-20261007/`、`refresh-20261108/` 备用路径）。
- 以后新增站点时，在 `nodejs/src/spider/video/` 新增独立规则并注册到 `nodejs/src/router.js` 的 `spiders` 数组即可。

### 内容复核清单工具

在 `nodejs` 目录运行 `node tools/review-source-metadata.mjs`，可生成仅保存在本机的 `review-output/moderation-review-日期.csv` 和 `review-output/coverage.json`（默认扫描 JAVDAY 的 AI短剧与无码全部分类及最近更新、有码前 3 页，可通过 `JAVDAY_PAGE_LIMIT` 限制页数）。

## 相关文档

- 编译、发布与规则开发约定：[AGENTS.md](AGENTS.md)
- 当前验证范围与状态记录：[docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md)
- NAS 自托管 TVBox HTTP 接口说明：[TVBOX.md](TVBOX.md)
