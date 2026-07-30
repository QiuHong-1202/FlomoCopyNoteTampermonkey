# flomo 笔记复制按钮

一个用于 flomo 网页版的 Tampermonkey 用户脚本，为每条笔记添加 Markdown 复制按钮。

脚本文件：[flomo-copy-note.user.js](./flomo-copy-note.user.js)

## 功能

- 左键复制按钮：复制 Markdown 正文，默认排除标签
- 右键复制按钮：复制包含标签的完整内容
- 保留段落、列表、链接、引用、强调和代码块等格式
- 自动处理滚动加载和页面动态更新
- 按钮样式与 flomo 原生“更多”按钮保持一致

## 安装

1. 安装并启用 Tampermonkey。
2. 打开 [flomo-copy-note.user.js](./flomo-copy-note.user.js)，复制全部内容。
3. 在 Tampermonkey 中新建用户脚本，粘贴并保存。
4. 打开或刷新 [flomo 网页版](https://v.flomoapp.com/)。

## 使用

- 左键点击复制图标，复制不含标签的笔记正文。
- 右键点击复制图标，复制包含标签的完整笔记内容。
- 复制成功后，按钮会短暂显示完成状态。

脚本通过 Tampermonkey 的剪贴板权限写入文本，不会修改或删除 flomo 中的笔记。

## 本地验证

在本目录运行：

```powershell
node --check .\flomo-copy-note.user.js
```
