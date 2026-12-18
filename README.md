# 文本代码比对 · Text & Code Diff

独立纯前端网页，在浏览器本地逐行比对文本与代码，不依赖登录、后端接口或原站点，代码不会上传服务器。

- 在线使用（GitHub Pages，公开免登录）：https://bobubaby.github.io/text-code-diff/
- 源码仓库：https://github.com/bobubaby/text-code-diff
- Qoder Sites 镜像：https://text-code-diff-o0v1hfsf4k2.qoder.zone/

## 功能

- 左右分栏并排查看差异，或单栏统一视图依次显示删除与新增行
- 代码语法高亮，差异行与行内改动分别着色
- 左右两栏双向同步滚动（纵向与横向），保持行对齐
- 双向替换：用一侧的单行、片段或整份内容覆盖另一侧，支持撤销 / 重做
- 比对规则：忽略缩进与行首尾空白、忽略大小写、忽略空行
- 折叠超过 8 行的连续相同区域（可展开），长行自动换行可切换
- 差异导航：上一处 / 下一处（`Alt + ↑ / ↓`），`Ctrl/⌘ + Enter` 开始比对
- 打开或拖入本地文件（最大 5 MB）、复制、清空、交换左右两侧、下载比对结果
- 整页填满视口不滚动，内部面板滚动

## 本地开发

```bash
npm install
npm run dev      # http://localhost:5190
npm run build    # 输出 dist/
npm run preview  # http://localhost:4190
```

## 部署

- GitHub Pages：推送到 `main` 分支后由 `.github/workflows/deploy-pages.yml` 自动构建并发布 `dist/`
- 构建产物为纯静态 HTML / JS / CSS，可托管到任何静态站点服务

## 相关项目

- [JSON 格式化（json-format）](https://github.com/bobubaby/json-format) — 同样本地运行、免登录的 JSON 美化、压缩与校验工具，支持语法高亮、大整数保留、重复键提醒与精准错误定位
  - 在线使用：https://bobubaby.github.io/json-format/
