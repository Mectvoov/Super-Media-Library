# Imagine：Super Media Library 定制版

基于 AlbusGuo 的 [Imagine 2.1.0](https://github.com/AlbusGuo/albus-imagine/tree/256b17c93feb5e8136260987eea35bd07fb1ab62)；上游版本和此处的修改均按 [GNU AGPL v3](LICENSE) 提供。上游作者与致谢见 [原 README](README.md)。

2026-11-28 的本地修改：

- 视图标签右键与视图编辑器的「⋮」共用复制、删除操作。
- 增加按媒体库目录和按作品图库目录浏览的临时范围，不更改已保存视图。
- 修复视图自定义面板被点击遮罩挡住的问题。

## 构建

在本目录中使用 Node.js（最低版本见 `package.json`）运行：

```sh
npm ci
npm test -- --runInBand
npm run build
```

`dist/` 中生成的 `main.js`、`manifest.json` 和 `styles.css` 对应库根目录 `.obsidian/plugins/albus-imagine/` 中的三个程序文件。重新部署时不要覆盖 `data.json`。
