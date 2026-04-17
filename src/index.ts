import { Hono } from 'hono'

type Bindings = {
  // 默认的自定义 UA（全局生效）
  CUSTOM_UA?: string
  // 允许代理的目标 host 白名单，逗号分隔；留空表示不限制
  ALLOWED_HOSTS?: string
  // 可选：访问本服务所需的 Bearer token；留空则不校验
  ACCESS_TOKEN?: string
  // 其余任意 CUSTOM_UA_<HOST> 形式的 secret 都会被按 host 匹配
  [key: string]: string | undefined
}

const app = new Hono<{ Bindings: Bindings }>()

// host -> env key 规则：api.openai.com -> CUSTOM_UA_API_OPENAI_COM
function hostEnvKey(host: string) {
  return 'CUSTOM_UA_' + host.toUpperCase().replace(/[^A-Z0-9]/g, '_')
}

function pickUA(env: Bindings, host: string, reqUA: string | null) {
  return env[hostEnvKey(host)] || env.CUSTOM_UA || reqUA || ''
}

function isHostAllowed(env: Bindings, host: string) {
  if (!env.ALLOWED_HOSTS) return true
  return env.ALLOWED_HOSTS.split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .includes(host.toLowerCase())
}

function checkAuth(env: Bindings, req: Request) {
  if (!env.ACCESS_TOKEN) return true
  const h = req.headers.get('x-relay-token') || ''
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  return h === env.ACCESS_TOKEN || bearer === env.ACCESS_TOKEN
}

app.get('/', (c) =>
  c.text(
    [
      'custom-ua relay',
      '',
      'Usage:',
      '  <this-host>/<target-host>/<path>       e.g. /api.openai.com/v1/chat/completions',
      '  <this-host>/https://<target>/<path>    full URL form also works',
      '',
      'Secrets:',
      '  CUSTOM_UA                 default User-Agent',
      '  CUSTOM_UA_<HOST>          per-host override (dots/dashes -> _)',
      '  ACCESS_TOKEN              optional, require x-relay-token / Authorization: Bearer',
      '  ALLOWED_HOSTS             optional CSV whitelist',
    ].join('\n'),
  ),
)

app.all('*', async (c) => {
  const env = c.env
  const req = c.req.raw

  if (!checkAuth(env, req)) {
    return new Response('unauthorized', { status: 401 })
  }

  const url = new URL(req.url)
  // 去掉前导 '/'
  const rest = url.pathname.replace(/^\/+/, '')
  if (!rest) return new Response('missing target', { status: 400 })

  let target: URL
  try {
    if (/^https?:\/\//i.test(rest)) {
      target = new URL(rest + url.search)
    } else {
      const slash = rest.indexOf('/')
      const host = slash === -1 ? rest : rest.slice(0, slash)
      const path = slash === -1 ? '/' : rest.slice(slash)
      target = new URL(`https://${host}${path}${url.search}`)
    }
  } catch {
    return new Response('invalid target', { status: 400 })
  }

  if (!isHostAllowed(env, target.hostname)) {
    return new Response(`host not allowed: ${target.hostname}`, { status: 403 })
  }

  const headers = new Headers(req.headers)
  headers.delete('host')
  // 避免暴露本服务信息
  headers.delete('x-relay-token')
  headers.delete('cf-connecting-ip')
  headers.delete('cf-ipcountry')
  headers.delete('cf-ray')
  headers.delete('cf-visitor')
  headers.delete('x-forwarded-for')
  headers.delete('x-forwarded-proto')
  headers.delete('x-real-ip')

  const ua = pickUA(env, target.hostname, req.headers.get('user-agent'))
  if (ua) headers.set('user-agent', ua)
  else headers.delete('user-agent')

  const init: RequestInit = {
    method: req.method,
    headers,
    body:
      req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
    redirect: 'manual',
  }

  const upstream = await fetch(target.toString(), init)

  const respHeaders = new Headers(upstream.headers)
  respHeaders.delete('content-encoding')
  respHeaders.delete('content-length')
  respHeaders.delete('transfer-encoding')

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: respHeaders,
  })
})

export default app
