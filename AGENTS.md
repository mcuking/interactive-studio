# Agent Instructions

## Commit Message 规范

所有提交（包括功能、修复、重构、文档、测试和杂项）统一使用以下格式：

```text
<type>(<module>): <description>
```

- `<type>`：必填，小写英文提交类型，使用 Conventional Commits：`feat`（新功能）、`fix`（缺陷修复）、`refactor`（重构）、`perf`（性能优化）、`docs`（文档）、`test`（测试）、`style`（样式/格式）、`build`（构建/依赖）、`ci`（持续集成）、`chore`（杂项）、`revert`（回滚）。
- `<module>`：必填，写在英文圆括号内，使用小写英文模块名（多个单词用 kebab-case），如 `export`、`player`、`pipeline`、`ai`、`server`、`web`、`shared`、`docs`、`agents`；优先使用能直接定位改动范围的具体模块名。
- `<description>`：必填，写在英文冒号 `:` 和一个空格之后，使用英文、祈使句、小写开头，简洁说明本次改动，句末不加句号。
- 标题全英文；正文可选，如需填写也使用英文，说明改动内容、原因、影响或验证方式。破坏性变更可在类型或模块后加 `!`，并在正文中说明。
- 正确示例：
  - `feat(export): add multi-track FFmpeg export with persistent jobs`
  - `fix(player): resume playback from the latest save`
  - `docs(agents): define commit message format and push workflow`
- 错误示例：`feat: 新增导出功能`（缺少模块）、`feat(export): 新增导出功能`（描述不是英文）、`feat(导出): add export`（模块不是英文）。

## Git 交付约定

- 每完成一个功能或一项独立、可交付的改动，在实现并完成相关验证后，必须立即按上述规范提交；不要等用户提醒，也不要把已完成的工作长期留在工作区。
- 提交成功后直接 `git push` 到当前分支的上游，无需再次询问或等用户提醒；确保远端已更新后再视为交付完成。
- 提交前检查 `git status` 和 `git diff`，只暂存并提交当前任务相关的改动，不夹带无关改动、构建产物、临时文件或本地数据。
- 仅当用户明确要求“只提交、不推送”，或推送被远端拒绝、需要强制推送等风险操作时，才停下来说明。未经用户明确要求，不得改写已推送的历史或使用强制推送。
