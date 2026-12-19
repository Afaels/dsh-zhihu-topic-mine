/**
 * dsh-zhihu-topic-miner
 *
 * 注册两部分能力：
 * 1. zhihu-topic-miner skill：约束选题挖掘流程。
 * 2. zhihu_* 原生工具：在 DSH 宿主进程内调用官方 zhihu-cli。
 *
 * 安全边界：
 * - 不存储、不硬编码任何密钥。
 * - 通过 ctx.credentials.resolve("ZHIHU_ACCESS_SECRET") 每次按需解析凭据。
 * - 只把凭据放进子进程环境变量，不放进模型可见参数、命令字符串或返回结果。
 * - 工具只暴露预定义 CLI 子命令，不接受任意 shell 命令。
 */
import { access, readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const SKILL_NAME = 'zhihu-topic-miner'
const PROVIDER_NAME = 'dsh-zhihu-topic-miner'
const CREDENTIAL_REF = 'ZHIHU_ACCESS_SECRET'
const ZHIHU_SKILL_VERSION = '0.8.1'
const ZHIHU_MIN_CLI_VERSION = '0.8.0'
const SKILL_FILE = fileURLToPath(new URL('./skills/zhihu-topic-miner/SKILL.md', import.meta.url))
const SKILL_DIRECTORY = fileURLToPath(new URL('./skills/zhihu-topic-miner/', import.meta.url))
const DESCRIPTION = '用户提供一篇写得顺手、顺畅的知乎文章链接，并希望从文章内部发掘后续选题时使用。逐篇独立委派子代理，输出至少五个原文证据链明确的候选，禁止跨篇抽象和热榜凑数。'

export const name = PROVIDER_NAME
export const inject = ['skills', 'tools', 'credentials']

export function apply(ctx) {
  registerSkill(ctx)

  const run = createCliRunner(ctx)
  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_status',
    description: '检查知乎 CLI 安装、版本和兼容性。无需业务凭据。',
    parameters: {},
    auth: false,
    buildArgs: () => ['status', '--skill-version', ZHIHU_SKILL_VERSION, '--min-cli-version', ZHIHU_MIN_CLI_VERSION],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_quota',
    description: '查询当前知乎开放平台各项能力剩余额度。',
    parameters: {},
    buildArgs: () => ['quota'],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_my_content',
    description: '读取当前凭证所属账号的指定创作全文。用于用户给出的本人回答、文章或想法链接。',
    parameters: {
      contentUrl: { type: 'string', description: '知乎创作链接' },
    },
    required: ['contentUrl'],
    buildArgs: (args) => ['me', 'content', '--content-url', args.contentUrl],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_my_contents',
    description: '分页读取当前账号创作列表，仅用于定位本人旧作；不要遍历全部内容。',
    parameters: {
      type: { type: 'string', enum: ['all', 'answer', 'article', 'pin', 'video'], description: '创作类型' },
      sort: { type: 'string', enum: ['ts', 'like_count'], description: '排序字段' },
      order: { type: 'string', enum: ['desc', 'asc'], description: '排序方向' },
      offset: { type: 'integer', description: '偏移量', minimum: 0 },
      limit: { type: 'integer', description: '返回数量', minimum: 1, maximum: 50 },
    },
    buildArgs: (args) => [
      'me', 'contents',
      '--type', args.type ?? 'all',
      '--sort', args.sort ?? 'ts',
      '--order', args.order ?? 'desc',
      '--offset', String(args.offset ?? 0),
      '--limit', String(args.limit ?? 20),
    ],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_my_stats',
    description: '读取当前账号创作统计。',
    parameters: {
      type: { type: 'string', enum: ['all', 'answer', 'article', 'pin', 'video'] },
    },
    buildArgs: (args) => ['me', 'stats', '--type', args.type ?? 'all'],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_search',
    description: '搜索知乎站内或全网内容。返回原始链接；摘要不等于全文。',
    parameters: {
      query: { type: 'string', description: '搜索关键词' },
      source: { type: 'string', enum: ['zhihu', 'global'], description: '搜索范围' },
      count: { type: 'integer', description: '返回数量', minimum: 1, maximum: 20 },
    },
    required: ['query'],
    buildArgs: (args) => [
      'search', args.source ?? 'zhihu',
      '--query', args.query,
      '--count', String(args.count ?? 8),
    ],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_question_recommend',
    description: '按账号画像或指定主题推荐适合回答的问题。',
    parameters: {
      query: { type: 'string', description: '可选主题关键词' },
      count: { type: 'integer', description: '返回数量', minimum: 1, maximum: 20 },
    },
    buildArgs: (args) => {
      const out = ['question', 'recommend', '--count', String(args.count ?? 10)]
      if (args.query) out.push('--query', args.query)
      return out
    },
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_question_answers',
    description: '读取指定问题下的回答摘要。接口只提供摘要时必须标注为摘要。',
    parameters: {
      questionUrl: { type: 'string', description: '知乎问题链接' },
      limit: { type: 'integer', description: '返回数量', minimum: 1, maximum: 30 },
    },
    required: ['questionUrl'],
    buildArgs: (args) => [
      'question', 'answers',
      '--question-url', args.questionUrl,
      '--limit', String(args.limit ?? 10),
    ],
    run,
  }))

  ctx.tools.register(defineZhihuTool({
    name: 'zhihu_hot',
    description: '读取知乎热榜。仅在用户明确需要热榜线索时使用。',
    parameters: {
      limit: { type: 'integer', description: '返回数量', minimum: 1, maximum: 50 },
    },
    buildArgs: (args) => ['hot', '--limit', String(args.limit ?? 30)],
    run,
  }))
}

function registerSkill(ctx) {
  ctx.skills.registerProvider(() => ({
    name: PROVIDER_NAME,
    async list(options) {
      options?.signal?.throwIfAborted()
      return [{
        name: SKILL_NAME,
        description: DESCRIPTION,
        invocation: { modelInvocable: true, userInvocable: true },
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: SKILL_DIRECTORY },
        rank: 600,
        locator: SKILL_FILE,
        path: SKILL_FILE,
      }]
    },
    async get(candidate, options) {
      options?.signal?.throwIfAborted()
      if (candidate.name !== SKILL_NAME) return undefined
      const raw = await readFile(SKILL_FILE, 'utf8')
      options?.signal?.throwIfAborted()
      return {
        name: SKILL_NAME,
        description: DESCRIPTION,
        invocation: { modelInvocable: true, userInvocable: true },
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: SKILL_DIRECTORY },
        path: SKILL_FILE,
        content: stripFrontmatter(raw).trim(),
      }
    },
  }))
}

function defineZhihuTool({ name, description, parameters, required = [], auth = true, buildArgs, run }) {
  const properties = Object.fromEntries(Object.entries(parameters).map(([key, spec]) => [key, {
    type: spec.type,
    ...(spec.description ? { description: spec.description } : {}),
    ...(spec.enum ? { enum: spec.enum } : {}),
    ...(spec.minimum !== undefined ? { minimum: spec.minimum } : {}),
    ...(spec.maximum !== undefined ? { maximum: spec.maximum } : {}),
  }]))

  return {
    name,
    description,
    host: 'independent',
    parameters: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          data: {},
        },
        required: ['ok', 'data'],
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: typeof value.data === 'string' ? value.data : JSON.stringify(value.data, null, 2),
      }],
    },
    async execute(args, exec) {
      validateArgs(args, parameters, required)
      const data = await run(buildArgs(args), { auth, signal: exec.signal })
      return { ok: true, data }
    },
  }
}

function validateArgs(args, specs, required) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) invalid('参数必须是对象')
  for (const key of required) {
    if (args[key] === undefined || args[key] === null || args[key] === '') invalid(`缺少必填参数 ${key}`)
  }
  for (const [key, value] of Object.entries(args)) {
    const spec = specs[key]
    if (!spec) invalid(`未知参数 ${key}`)
    if (value === undefined) continue
    if (spec.type === 'string' && typeof value !== 'string') invalid(`${key} 必须是字符串`)
    if (spec.type === 'integer' && (!Number.isInteger(value))) invalid(`${key} 必须是整数`)
    if (spec.enum && !spec.enum.includes(value)) invalid(`${key} 不在允许范围内`)
    if (spec.minimum !== undefined && value < spec.minimum) invalid(`${key} 小于允许值`)
    if (spec.maximum !== undefined && value > spec.maximum) invalid(`${key} 大于允许值`)
  }
}

function invalid(message) {
  const error = new Error(message)
  error.code = 'INVALID_ARGS'
  throw error
}

function createCliRunner(ctx) {
  let cliPromise

  async function resolveCli() {
    if (!cliPromise) {
      cliPromise = (async () => {
        const candidates = [
          process.env.ZHIHU_CLI_PATH,
          join(homedir(), '.local/share/zhihu-cli/current/zhihu-cli'),
          '/usr/local/bin/zhihu-cli',
          '/usr/bin/zhihu-cli',
        ].filter(Boolean)
        for (const candidate of candidates) {
          try {
            await access(candidate, 1)
            return candidate
          } catch {
            // try next candidate
          }
        }
        const error = new Error('未找到知乎 CLI。请设置 ZHIHU_CLI_PATH 或安装官方 zhihu-cli。')
        error.code = 'ZHIHU_CLI_NOT_FOUND'
        throw error
      })()
    }
    return cliPromise
  }

  return async function runCli(args, { auth, signal }) {
    const cli = await resolveCli()
    let secret
    if (auth) {
      const credential = await ctx.credentials.resolve(CREDENTIAL_REF)
      if (!credential?.value) {
        const error = new Error('未配置 ZHIHU_ACCESS_SECRET。请在 DSH 凭据设置中配置，或通过宿主环境变量注入。')
        error.code = 'ZHIHU_CREDENTIAL_MISSING'
        throw error
      }
      secret = credential.value
    }

    try {
      const { stdout } = await execFileAsync(cli, args, {
        env: secret ? { ...process.env, [CREDENTIAL_REF]: secret } : process.env,
        signal,
        timeout: 120_000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      })
      const text = stdout.trim()
      if (!text) return {}
      try {
        return JSON.parse(text)
      } catch {
        return text
      }
    } catch (error) {
      if (secret) {
        error.message = error.message.split(secret).join('[REDACTED]')
        if (error.stderr) error.stderr = error.stderr.split(secret).join('[REDACTED]')
        if (error.stdout) error.stdout = error.stdout.split(secret).join('[REDACTED]')
      }
      throw error
    }
  }
}

function stripFrontmatter(raw) {
  if (!raw.startsWith('---\n')) return raw
  const end = raw.indexOf('\n---\n', 4)
  return end < 0 ? raw : raw.slice(end + 5)
}
