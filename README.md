# flomo Copy Note

一个用于 flomo 网页版的 Tampermonkey 用户脚本，为每条笔记添加 Markdown 复制按钮。

## 功能

- 左键复制按钮：复制 Markdown 正文，默认排除标签
- 右键复制按钮：复制包含标签的 Markdown 内容
- 保留段落、列表、链接、引用、强调和代码块等格式
- 自动处理滚动加载和页面动态更新
- 按钮样式与 flomo 原生“更多”按钮保持一致

## 安装

1. 安装 Tampermonkey。
2. 新建用户脚本。
3. 将 `flomo-copy-note.user.js` 的内容粘贴进去并保存。
4. 打开或刷新 `https://v.flomoapp.com/`。

## 使用

- 左键点击复制图标，复制不含标签的笔记正文。
- 右键点击复制图标，复制包含标签的完整笔记内容。
