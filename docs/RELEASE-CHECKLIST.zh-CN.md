# 首次发布审核清单

这份清单只供维护者使用。发布前先核对最新本地提交与本次生成的附件。没有发布授权时停在本地。

## 审核候选包

- [ ] 查看 `git status -sb`、`git log --oneline origin/main..HEAD`、`git diff --stat origin/main..HEAD`。确认没有工程、个人路径、诊断数据和本机配置。
- [ ] 如审核中又改了源文件，在干净的仓库副本执行下列命令。需要 Git、Node.js、npm 和 Python 3。安装发行包的用户不用运行这些命令。

```sh
npm ci
npm run build
npx tsc -p packages/vscode-extension --noEmit
npm test
npm run package:vsix
python3 scripts/prepare-release.py
cd dist/release
shasum -a 256 -c *.sha256
```

- [ ] 把工具 ZIP 解压到含空格的目录，运行 `node codesys-anywhere.cjs help`。核对两份 README 的 MCP 配置样例，替换客户端路径后查询状态。刻意传入空 `--workspace` 应报错退出，不能在当前目录建仓库。不要在真实工程上测试错误命令。
- [ ] 只上传同一次构建生成的 VSIX、独立工具 ZIP 和两个同名 .sha256。重新打包后校验值可能变化。不要上传整个 dist 或工作区。
- [ ] 用最终 VSIX 在 Windows 更新安装并重载窗口。只打开可信测试副本，关闭另一个同步客户端。检查共享盘 Git、双轨历史、只读工程配置与启动脚本路径。
- [ ] 复核偶发掉线和合并草稿。正常操作几分钟，观察是否仍卡顿。用测试注释制造一次重叠编辑，保存合并草稿后确认主按钮变化，取消时两边不写入，确认后才应用。不要触碰原始工程或 PLC。
- [ ] 首次导入验收建议在 Windows 本地独立空目录进行。选择测试副本，核对工作区结构、Bridge 路径和设备包。当前 Windows 实测使用了共享目录。
- [ ] 如果出现误写目标、丢失未保存修改、保护失效、发行包泄露私有数据或安装失败，停止发布。不要为通过验收清除项目已有诊断。

- [ ] 在已授权的离线工程副本中更新并重启 Bridge。对照库管理器逐层核对版本、参数名和引用值。检查无权限、仅支持名称、循环依赖和读取不全的提示。禁止用默认值代替最终编译值。
- [ ] 选取同名变量、联锁和重复赋值样例，核对作用域、行号、调用入口及映射。记录冷启动和共享目录查询耗时。不要上传现场记录或带私有配置的报告。
- [ ] 本地发行目录可能同时保留上一候选版。只选择 0.6.0 的四个文件。

## 决定发布后由维护者执行

1. 确认目标仓库、主分支和准备发布的提交。自行推送审核过的主分支，先不建标签。
2. 在 GitHub 的 **Actions → Offline release checks → Run workflow** 选择主分支。分别检查三台临时机器的日志。这项流程仅运行离线测试，不连接工程，不上传包，不发布。首次运行前核对 Actions 的权限和计费设置。[手动运行说明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
3. 通过后到 **Releases → Draft a new release**，选择新标签 `v0.6.0`，指向审核过的提交。已有同名标签时先核对，不要移动已发布标签。
4. 使用 [英文发布文案](RELEASE-0.6.0.md)，上传四个附件。先保存草稿，复查链接、版本、文件名和校验值。首轮想小范围试用时可选择预发布。
5. 决定公开时再点击发布。用未登录窗口确认两个安装包可下载。核对下载件 SHA-256。GitHub Release 与 VS Code Marketplace 分开管理。[GitHub 发布说明](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)
