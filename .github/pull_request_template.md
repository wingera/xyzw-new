## 变更摘要

<!-- 简要说明本次 PR 做了什么、解决了什么问题 -->

- 

## 关联 Issue（可选）

<!-- 例如：Closes #12 -->

## 影响范围

- [ ] 前端工作台 (`apps/web`)
- [ ] 后端服务与调度 (`apps/api`)
- [ ] 游戏协议 (`packages/protocol`)
- [ ] 共享契约 / 工具 (`packages/contracts` / `packages/shared`)
- [ ] CI / 部署 / 脚本 / 文档 (`.github` / `deploy` / `scripts` / `docs`)

## 验证检查

- [ ] `npm run check:structure` 通过
- [ ] `npm run build` 通过
- [ ] `npm run typecheck` 通过
- [ ] 相关单元测试通过（如适用）

## 安全自检

- [ ] 未提交 `.env`、真实密钥、数据库文件、Token、Cookie 或 BIN 原文
- [ ] 涉及新接口/写操作时已使用 `@xyzw/contracts` Zod 校验并确认鉴权与 CSRF
- [ ] 如变更了数据库 Schema，已附带 Drizzle 迁移文件

## 补充说明 / 截图（可选）
