# simple-proxy

零依赖 Anthropic 代理。一个文件 `index.js`，Node 24+ 直接跑。

## 环境变量

- `PROXY_API_KEY` — 客户端访问本服务用的 Bearer token
- `AI_INTEGRATIONS_ANTHROPIC_BASE_URL` — Anthropic 上游地址（Replit 集成会自动注入）
- `AI_INTEGRATIONS_ANTHROPIC_API_KEY` — Anthropic API key（同上）
- `PORT` — 监听端口，默认 3000

## 路由

| 方法 | 路径 | 说明 |
|------|------|------|
| GET  | `/api/health`   | 健康检查 |
| GET  | `/proxy-info`   | 返回 baseUrl / apiKey / models（公开，方便客户端拉配置） |
| GET  | `/v1/models`    | 列出支持的模型（需 auth） |
| POST | `/v1/messages`  | 透传到 Anthropic，支持 SSE 流式（需 auth） |

## 本地

```bash
PROXY_API_KEY=test \
AI_INTEGRATIONS_ANTHROPIC_BASE_URL=https://api.anthropic.com \
AI_INTEGRATIONS_ANTHROPIC_API_KEY=sk-ant-xxx \
npm run dev
```
