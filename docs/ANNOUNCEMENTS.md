# PicLite 公告发布

打开 GitHub 的 [发布 PicLite 公告](https://github.com/amiaoapp/PicLite/actions/workflows/publish-announcement.yml)，使用对仓库有写入权限的账号登录。在 `main` 分支点 **Run workflow**：

1. 类型选 `update`（更新公告）或 `community`（社群通知）。
2. 填写标题和正文。正文可用 `text`（纯文字）或 `html`（简单排版），最多 4000 字符。
3. 可选填按钮文字和 HTTPS 链接，两项一起填写。例如“查看更新”配 PicLite 的 GitHub Release 链接，或“加入群聊”配 QQ、Telegram 的邀请链接。
4. 点击 **Run workflow**。成功后，[公告接口](https://raw.githubusercontent.com/amiaoapp/PicLite/piclite-notices/announcement.json)返回当前公告。

只保留一条正在显示的公告。发布新公告会替换它；选择 `clear` 并留空其他字段可以撤下。内容会公开，旧公告仍可能保存在 Git 历史中。

HTML 支持段落、换行、加粗、斜体、列表、引用、行内代码和链接。例如：
`<p>PicLite 已更新。</p><ul><li>修复批量导出</li><li>新增 <strong>ZIP 打包</strong></li></ul>`。
不显示图片、脚本、自定义样式或嵌入网页。正文链接和按钮支持 PicLite 的 GitHub 仓库、appmiao.com、Telegram（t.me），以及 qm.qq.com、qun.qq.com、weixin.qq.com、mp.weixin.qq.com。

也可以从命令行调用同一个发布接口（先登录 GitHub CLI）：

```sh
gh workflow run publish-announcement.yml --repo amiaoapp/PicLite --ref main \
  -f category=update -f format=text -f title='PicLite 更新' -f body='新版已发布'
```

带此功能的桌面端、网页版和 Docker 网页工作台从同一接口读取：打开工作台会检查，前台约每 10 分钟再查一次，内容还可能受 GitHub 缓存影响。用户关闭公告后，同一条不会再弹出。离线时不影响工作台使用。公告独立于桌面自动更新，也不影响 MCP。
