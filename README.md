# 妙搭

妙搭是一个一站式 AI Agent 工作空间，将角色、知识库、插件和工作流像积木一样组合，让智能体从想法走向执行。项目内部仍保留 `minicoze` 包名与服务标识，以避免破坏现有依赖和运行配置。

## 目录

- `apps/web`：React + Vite 前端。
- `apps/backend`：NestJS 业务 API，也是数据库的唯一访问入口。
- `apps/agent`：FastAPI Agent 服务，后续承载模型、检索和工作流执行。
- `packages/shared`：前端与 NestJS 已经实际共用的稳定 TypeScript 类型；当前仅包含健康检查响应。
- `docs`：架构边界和协作约定。

## 环境要求

- Node.js 26.13.1（统一版本；officeparser 8.9.0 要求 `>=26.12.1`。如沿用 Node 24，必须 `>=24.22.1`）
- pnpm 12+
- Python 3.11+
- 运行 Python 测试时设置 `PYTHONUTF8=1`，避免中文夹具按系统 GBK 解码
- Docker Desktop（用于 PostgreSQL/pgvector）

本机已按解析分支的 GitHub 最新说明安装 Node 26.13.1 和 pnpm 12.9.1。
在本仓库的新 PowerShell 终端运行 `. ./scripts/use-project-env.ps1`，为当前终端加载固定版本并设置 `PYTHONUTF8=1`。
该脚本使用 `%LOCALAPPDATA%/minicoze-tools` 中的本机工具，不修改系统 PATH；其他机器可按 `.nvmrc` 和 `packageManager` 安装相同版本。
脚本还会为 Windows esbuild 配置专用临时目录及其完整性标签，避免大文件转换时无法删除交接文件；不更改仓库或工具程序的完整性标签。
安装来源和合并差异见 [本次合并记录](docs/parsing-merge-2026-11-25.md)，迁移、真实 OCR 上传与构建结果见 [恢复验收记录](docs/parsing-upload-acceptance-2026-11-25.md)。

## 首次安装（Windows PowerShell）

```powershell
Copy-Item .env.example .env
pnpm install
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r apps/agent/requirements.txt
pnpm --filter @minicoze/backend prisma:generate
```

## 插件 MVP 边界

- 页面仅提供现有插件目录和智能体绑定，不开放自定义插件创建或直接测试。
- 后端启动时在事务内同步内置插件，保留已有启停状态；从代码移除的内置插件只停用、不删除历史记录。插件 ID 或工具名冲突会阻止启动，不覆盖其他类型插件。
- 数据库必须可用，不再以可执行内存目录降级。目录在启动或 `reload()` 时刷新；执行前另查数据库，已停用或移除的工具返回 `TOOL_NOT_FOUND`，状态查询失败返回 HTTP 503。已经开始的调用不会被撤销。
- `PUT /api/agents/:agentId/plugins` 的绑定项仅接受 `pluginId` 和 `enabled`。显式传入 `autoInvoke`、`sortOrder` 或 `config` 返回 400；历史字段保留但不参与 MVP 执行，普通启停不清空历史配置。解除绑定会删除对应绑定记录。

## 本地启动

先准备 Agent 的 Python 虚拟环境，并按 [OCR Worker 安装说明](apps/ocr-worker/README.md) 安装独立 OCR 环境、下载模型及配置凭证，再在一个终端启动四个服务：

```powershell
docker compose up -d
pnpm dev
```

也可以分别执行 `pnpm dev:web`、`pnpm dev:backend`、`pnpm dev:agent` 和 `pnpm dev:ocr`。默认地址：

- Web：http://localhost:5173
- Backend 健康检查：http://localhost:3000/api/health
- Agent 健康检查：http://localhost:8000/health
- OCR 模型就绪检查：http://127.0.0.1:8001/ready

知识库可通过 `.env` 的 `MULTIMODAL_RETRIEVAL_ENABLED=true`、`MULTIMODAL_BASE_URL` 和 `MULTIMODAL_API_KEY` 启用图片语义检索（使用兼容硅基流动的 Qwen3-VL Embedding/Reranker 接口）。执行数据库迁移并重启后，已有图片、PDF、Word/PPT 资料需要在资料列表点击“重建索引”。图片直接向量化；PDF 按完整页面建立视觉片段；Word/PPT 保留内嵌图片及相邻段落/幻灯片原文。原有文字语义检索继续保留，两路候选由多模态重排器统一排序，结果中可查看命中原图及页码。视觉片段最多 50 张/页，总计 50 MiB，超限明确报错。调用外部模型会产生相应费用和延迟。聊天检索保留文字与图片的语义召回，命中后将切片保存的正文、OCR 文字、画面说明和来源位置交给 Agent 当前模型。可用的画面说明取决于入库时的配置。
- PostgreSQL：localhost:5432

## 环境变量

- Web：`VITE_API_BASE_URL`
- Backend：`PORT`、`WEB_ORIGIN`、`AGENT_SERVICE_URL`、`DATABASE_URL`
- Agent：`AGENT_PORT`、`BACKEND_ORIGIN`、`INTERNAL_SERVICE_TOKEN`、`DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`；完整配置见 `.env.example`。

Backend 与 Agent 共用根目录 `.env`，因此分别使用 `PORT` 和 `AGENT_PORT`，避免端口配置互相覆盖。

停止数据库但保留数据：`docker compose down`。只有明确需要清空本地数据库时才执行 `docker compose down -v`。

## 验证

```powershell
pnpm typecheck
pnpm build
pnpm test
docker compose config --quiet
```

开发前请阅读 [架构与协作约定](docs/architecture.md)和[开发指南](docs/development.md)。真实密钥和本地 `.env` 不得提交到仓库。

## Agent Runtime（Week 2）

`POST /internal/runtime/run` 和 `POST /internal/runtime/stream` 供 NestJS 调用，均要求 `Authorization: Bearer <INTERNAL_SERVICE_TOKEN>`；浏览器和公开 API 不直接调用 FastAPI。工作流可通过 `from app.runtime import call_model, ModelError` 复用单次模型能力。

启动前配置本地 `.env` 的模型凭据与内部凭证。执行 `python -m pytest apps/agent/tests -q` 可离线自测；显式执行 `python apps/agent/scripts/smoke_runtime.py --live` 会产生最多三次真实模型调用，启动临时本机服务并在结束后清理。该脚本会生成仅本次验收使用的内部凭证，不修改 `.env`。

接口样例、依赖桩边界及实际验收记录见 [第二周 Runtime 工作文档](docs/week2-agent-runtime-wang-yiheng.md)。

模型支持 DeepSeek 官方与硅基流动：继续使用 `DEEPSEEK_API_KEY`、`DEEPSEEK_BASE_URL`、`DEEPSEEK_MODEL` 配置凭据、基础地址和完整模型 ID。硅基流动示例为 `https://api.siliconflow.cn/v1`、`deepseek-ai/DeepSeek-V3.2`；可设置 `MODEL_PROVIDER=siliconflow`（其官方域名也会自动识别）。硅基流动使用 `enable_thinking=false`，DeepSeek 官方使用 `thinking.type=disabled`。现有 `app.runtime.call_model` 导入与参数不变。

通用 OpenAI 兼容网关使用 `MODEL_PROVIDER=openai_compatible`，不发送上述供应商专有参数；未显式设置供应商时，非上述官方域名默认按通用网关处理。该模式需使用自己获授权的网关地址和凭据，不自动更换当前模型配置，也不自动重试。

`knowledge.result.data` 统一为 `{status,citations}`；`chunks`、片段正文和 `score` 仅用于 Runtime 内部模型上下文，不进入事件。根据完整请求的剩余空间选择资料后才发送来源事件，单个超长文字片段可生成有来源的摘要。

默认沿用环境中的代理；若本机代理无法访问模型服务、而直连正常，可在本地设置 `MODEL_TRUST_ENV=false`，只对模型 HTTP 客户端禁用环境代理，证书验证仍开启。

HTTP Knowledge/Plugin Provider 已接入应用入口：`BACKEND_SERVICE_URL` 指向 NestJS 根地址（不要带 `/api`），知识库使用 `INTERNAL_SERVICE_TOKEN`，插件使用独立 `PLUGINS_SERVICE_TOKEN`；缺凭证时明确拒绝调用。Agent 通过内置 search_bound_knowledge 工具按当前问题选择是否检索，不因历史问过知识库而逐轮强制检索；报时等问题直接使用相应插件。知识库搜索工具只接受可选的搜索词；Runtime 使用本轮绑定的全部知识库，后端核验权限。知识检索每库5条，最多50条候选，经去重、排序和完整片段预算选择。检索提示只在当前回答气泡中临时显示，完成后隐藏；引用保留在运行记录中。Runtime 先规划本轮目标和必要能力，再执行授权工具；每轮最多 12 次工具循环、32 次工具执行，允许改写问题再次检索。

工具执行与最终表达分离：执行阶段保留主模型和工具能力；资料足够后，最终请求保留 Agent 人设、个人偏好、历史和真实工具结果，不携带工具声明。身份、事实与表达检查仅提供建议；即使建议修正或补充资料，也直接交付已有的有效正文，不因检查结论反复改写、追加工具或返回失败。需要的工具仍由规划和执行阶段自主选择。内部执行草稿不进入用户对话，空回复、接口错误和工具协议错误仍记录为失败。规划、执行、回答和检查分别记录 purpose，用量统计包含所有阶段；检查仍会增加一次模型调用。

连续对话根据最近成功运行中实际采用的引用，重新读取当前用户仍有权限、Agent 仍绑定、已就绪且启用的知识库片段，作为不可信参考数据静默带入后续轮次；不重复触发检索提示，也不把助手历史中的自述作为人物事实依据。生成最终回答时，历史引用、本轮检索资料、工具返回和草稿都放在连续对话之前，保留用户与助手的原角色，最后一条为当前问题。审核按说话人核对建议与指代，客观事实仍需来源支持。图片相关追问也可以复用已授权切片中的说明。预览与实际请求都计入这部分参考内容。

上下文默认 `CONTEXT_TOKEN_LIMIT=100000`，检索、工具定义、工具结果、历史和图片均使用同一计数路径。每次模型调用前检查，超长历史与工具文字分批摘要后继续，保留系统约束、当前问题、来源与完整工具调用关系；不会仅因聊天历史超过预算就直接中断。运行中通过 `context.updated` 显示完整请求的估算占用，模型返回后以供应商的实际输入用量校正，不把多次调用的累计消耗当作上下文占用。已缓存的 DeepSeek-V3、Qwen3-VL 官方 tokenizer 用于文本计数，其他模型使用标注为估算的保守计数；新环境可预缓存：`node scripts/agent-python.cjs -c "from tokenizers import Tokenizer; Tokenizer.from_pretrained('deepseek-ai/DeepSeek-V3'); Tokenizer.from_pretrained('Qwen/Qwen3-VL-8B-Instruct')"`。

“网页内容抓取”插件增加 `search_web(query)`，先搜索网页链接，再由模型按目的选择 `read_webpage(url)` 读取原文。只有绑定并启用插件的 Agent 才会获得这些工具，Runtime 本身不提供隐式联网能力。搜索当前读取 Bing 公共搜索结果页面，不需要额外 API Key；结果含真实标题、URL 与摘要。访问继续复用公开地址校验、DNS 固定、超时和响应大小限制；搜索页面格式变化或要求验证时明确返回工具失败，不能伪装成已找到资料。搜索未找到可靠资料时应如实说明，不能用知识库冒充联网结果。


未设置 `BACKEND_SERVICE_URL` 时，Runtime 暂沿用原有 `BACKEND_ORIGIN`，以兼容已配置的本地环境；新环境建议显式设置前者。
