# dsh-zhihu-topic-miner

让 DSH 从一篇“写得顺手”的知乎文章内部，寻找真正能续写的下一问。

## 安装

从源码目录安装：

```bash
git clone https://github.com/<you>/dsh-zhihu-topic-miner.git
dsh plugin --profile web add link:/absolute/path/to/dsh-zhihu-topic-miner
```

或从 Release 下载安装包后安装：

```bash
dsh plugin --profile web add /path/to/dsh-zhihu-topic-miner-0.1.0.tgz
```

重启 DSH Web。之后直接发送：

```text
这篇我觉得写得很顺，帮我找下一批选题：
https://www.zhihu.com/question/xxx/answer/xxx
```

也可以显式调用：

```text
/zhihu-topic-miner https://www.zhihu.com/question/xxx/answer/xxx
```

## 工作方式

1. 逐篇读取全文，先建立原文资产清单。
2. 每篇单独委派一个子代理；没有子代理能力时由主代理逐篇执行。
3. 每个候选必须给出“原文短句 → 未完成追问 → 平台真实问题 → 已有回答缺口 → 作者可补内容”的证据链。
4. 每篇至少输出 5 个主推荐，并明确第一顺位和主动淘汰项。
5. 多篇文章分别输出，不合并成共同框架。

## 数据通道

- **首选**：已安装的 `dsh-zhihu-dashboard` 工作台原生工具。
- **本插件备选**：内置 `zhihu_status`、`zhihu_my_content`、`zhihu_search`、`zhihu_question_recommend`、`zhihu_question_answers` 等原生工具，在 DSH 宿主进程内调用官方 `zhihu-cli`。
- **最后备选**：知乎开放平台 HTTP API；缺少凭据或遇到反爬时停止，不绕过。
- 缺少工作台时，插件只提示安装命令，需用户确认；不会自动安装第三方插件。
- 凭据通过 DSH 的 `ctx.credentials.resolve("ZHIHU_ACCESS_SECRET")` 按需解析，不写入插件、配置文件、模型上下文或返回结果。

## 环境要求

1. 安装官方 `zhihu-cli`。默认查找 `~/.local/share/zhihu-cli/current/zhihu-cli`，也可用 `ZHIHU_CLI_PATH` 指定。
2. 在 DSH 凭据设置中配置 `ZHIHU_ACCESS_SECRET`，或由宿主进程环境变量注入。
3. 重启 DSH Web。

## 文件结构

```text
index.js
cordis.patch.yml
skills/zhihu-topic-miner/SKILL.md
skills/zhihu-topic-miner/references/subagent-prompt.md
```

本插件注册指令型 skill 和受限知乎原生工具，不存储凭据，不自动发布内容，也不向模型暴露任意 shell 执行能力。
