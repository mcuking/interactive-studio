# Interactive Studio

AI 互动影游创作平台（对标造化工坊）：剧本 → 资产 → 分镜 → 视频 → 互动 → 发布的全链路创作工具。

## 技术栈

- **前端**：Vue 3 + Vite + TypeScript + Vue Flow（剧情树画布）+ Pinia
- **服务端**：Node.js + Fastify + TypeScript + SQLite（better-sqlite3，零依赖起步）
- **生成层**：executor 插件化架构，内置 Mock 生成器；接真实模型只需实现 `Executor` 接口
- **Monorepo**：npm workspaces（`apps/web` 前端、`apps/server` 服务端、`packages/shared` 共享类型）

## 快速开始

```bash
npm install
npm run dev        # 同时起 server(:3199) 和 web(:5199)
```

打开 http://localhost:5199

## 当前范围（M1-M4 + 发布快照）

- 项目 / 策划案 / 大纲 / 剧本三级生成（Mock LLM）
- 剧情树画布：节点编辑、分支连线、环路检测、可达性校验
- 资产系统：角色/场景/道具卡片、多定稿图、@引用注入（PromptAssembler）
- 统一生成任务队列：批量分镜脚本 → 示意图 → Mock 视频，排队面板 + 进度 + 失败重试
- **互动系统（M4）**：QTE 限时点击、条件分支（手写 Pratt parser 的安全表达式求值器，不用 eval）、变量系统（声明/effects/置灰选项）
- **分支播放器**：执行引擎（变量 HUD、QTE 覆盖层、选项条件判定）、断点续播（每 15s 自动存档 + 手动继续）、分支路径记录
- **发布快照**：发布前静态校验门禁（校验不过则阻止），快照不可变，播放器读 Release 不受后续编辑影响

## 目录

```
apps/
  web/       # Vue3 创作工作台 + 播放器
  server/    # Fastify API + 生成编排（Mock executor）
packages/
  shared/    # 前后端共享类型与协议（剧情树/资产/任务契约）
docs/
  tech-design.md   # 完整技术方案
```
