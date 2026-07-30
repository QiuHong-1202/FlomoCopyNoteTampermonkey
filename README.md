# SnowmanUserScripts

个人使用的油猴脚本仓库。每个脚本功能放在独立目录中，并维护自己的说明文档、脚本入口和测试资源。

## 脚本列表

| 脚本 | 功能 | 安装文件 |
| --- | --- | --- |
| [豆瓣 ↔ Bangumi 收藏同步助手](./douban-bangumi-sync/README.md) | 在豆瓣和 Bangumi 之间预览并双向同步收藏 | [安装脚本](./douban-bangumi-sync/douban-bangumi-sync.user.js) |
| [flomo 笔记复制按钮](./flomo-copy-note/README.md) | 将 flomo 笔记复制为 Markdown | [安装脚本](./flomo-copy-note/flomo-copy-note.user.js) |

## 目录结构

```text
.
├─ douban-bangumi-sync/
│  ├─ douban-bangumi-sync.user.js
│  ├─ README.md
│  └─ tests/
├─ flomo-copy-note/
│  ├─ flomo-copy-note.user.js
│  └─ README.md
└─ README.md
```

## 仓库约定

- 一个脚本功能对应一个顶层目录，目录使用小写 kebab-case 命名。
- 可安装入口以 `.user.js` 结尾，并与目录使用相同名称。
- 每个脚本目录必须包含独立的 `README.md`，说明功能、安装方式和使用方法。
- 测试、测试页面和脚本专用资源放在对应脚本目录内，不共用根目录。

安装或开发某个脚本时，请进入其目录查看详细说明。
