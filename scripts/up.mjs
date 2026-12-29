import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = fs.realpathSync(path.resolve(__dirname, '..'))
const RUNTIME_DIR = path.join(ROOT_DIR, '.balcao')
const LOGS_DIR = path.join(RUNTIME_DIR, 'logs')
const UPLOAD_DIR = path.join(RUNTIME_DIR, 'uploads')
const STATE_PATH = path.join(RUNTIME_DIR, 'state.json')

const COPY_ID = crypto.createHash('sha256').update(ROOT_DIR).digest('hex').slice(0, 8)
const COMPOSE_PROJECT = `balcao-${COPY_ID}`
const DB_NAME = `balcao_${COPY_ID}`
const DB_USER = 'balcao'
const DB_PASSWORD = 'balcao'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function stopProcessGroup(pid) {
  if (!isProcessAlive(pid)) return
  const sendSignal = (sig) => {
    try {
      process.kill(-pid, sig)
    } catch {
      try {
        process.kill(pid, sig)
      } catch {
        // already exited
      }
    }
  }

  sendSignal('SIGTERM')
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return
    await sleep(150)
  }
  sendSignal('SIGKILL')
  await sleep(200)
}

function isPortFreeOnHost(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.unref()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, host)
  })
}

async function isPortFree(port) {
  const ipv4 = await isPortFreeOnHost(port, '0.0.0.0')
  if (!ipv4) return false
  const loopback = await isPortFreeOnHost(port, '127.0.0.1')
  return loopback
}

async function findFreePort(startPort, reserved) {
  let port = startPort
  while (port < 65000) {
    if (!reserved.has(port) && (await isPortFree(port))) {
      reserved.add(port)
      return port
    }
    port += 1
  }
  throw new Error(`Nao foi possivel encontrar porta livre a partir de ${startPort}`)
}

function readState() {
  if (!fs.existsSync(STATE_PATH)) return null
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
  } catch {
    return null
  }
}

function writeState(state) {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true })
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

function runSync(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    stdio: 'inherit',
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`Comando falhou (${result.status}): ${cmd} ${args.join(' ')}`)
  }
}

function configureGitHooks() {
  const hooksDir = path.join(ROOT_DIR, '.githooks')
  if (!fs.existsSync(hooksDir)) return

  for (const entry of fs.readdirSync(hooksDir)) {
    const fullPath = path.join(hooksDir, entry)
    if (fs.statSync(fullPath).isFile()) {
      try {
        fs.chmodSync(fullPath, 0o755)
      } catch {
        // ignore chmod errors on filesystems that don't support POSIX modes
      }
    }
  }

  const res = spawnSync('git', ['-C', ROOT_DIR, 'config', 'core.hooksPath', '.githooks'], {
    stdio: 'pipe',
  })
  if (res.status !== 0) {
    console.warn('Aviso: nao foi possivel configurar core.hooksPath automaticamente.')
  }
}

function fileHash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function ensureDependencies(label, dir) {
  const lockPath = path.join(dir, 'package-lock.json')
  const nodeModulesPath = path.join(dir, 'node_modules')
  if (!fs.existsSync(lockPath)) return false

  const stampPath = path.join(RUNTIME_DIR, `deps-${label}.sha256`)
  const currentHash = fileHash(lockPath)
  const previousHash = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : ''

  if (fs.existsSync(nodeModulesPath) && previousHash === currentHash) {
    return false
  }

  console.log(`[up] Instalando dependencias (${label}) com npm ci...`)
  runSync('npm', ['ci'], { cwd: dir })
  fs.mkdirSync(RUNTIME_DIR, { recursive: true })
  fs.writeFileSync(stampPath, `${currentHash}\n`, 'utf8')
  return true
}

function getRunningComposeDbPort() {
  try {
    const out = execFileSync(
      'docker',
      ['compose', '-p', COMPOSE_PROJECT, '-f', path.join(ROOT_DIR, 'docker-compose.yml'), 'port', 'db', '5432'],
      { cwd: ROOT_DIR, stdio: ['ignore', 'pipe', 'ignore'] },
    )
      .toString()
      .trim()
    const match = out.match(/:(\d+)\s*$/)
    return match ? Number(match[1]) : null
  } catch {
    return null
  }
}

function tailLog(logPath, maxLines = 40) {
  if (!fs.existsSync(logPath)) return '(sem log)'
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n')
  return lines.slice(-maxLines).join('\n')
}

async function waitForHttp(url, { timeoutMs = 45000, checkPid, logPath, label }) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (checkPid && !isProcessAlive(checkPid)) {
      throw new Error(`${label} encerrou antes de ficar pronto.\n--- Log (${logPath}) ---\n${tailLog(logPath)}`)
    }
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry
    }
    await sleep(300)
  }
  throw new Error(`Timeout aguardando ${label} em ${url}.\n--- Log (${logPath}) ---\n${tailLog(logPath)}`)
}

function spawnDetached(bin, args, { cwd, env, logPath }) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const outFd = fs.openSync(logPath, 'w')
  const child = spawn(bin, args, {
    cwd,
    env,
    detached: true,
    stdio: ['ignore', outFd, outFd],
  })
  fs.closeSync(outFd)
  child.unref()
  return child.pid
}

function binPath(dir, name) {
  return path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name)
}

async function main() {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true })
  fs.mkdirSync(LOGS_DIR, { recursive: true })
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })

  configureGitHooks()

  const prevState = readState()

  // Encerra processos antigos desta copia (garante idempotencia numa segunda subida)
  if (prevState?.pids) {
    await stopProcessGroup(prevState.pids.web)
    await stopProcessGroup(prevState.pids.worker)
    await stopProcessGroup(prevState.pids.api)
  }

  // Instala dependencias respeitando package-lock.json
  ensureDependencies('root', ROOT_DIR)
  const apiInstalled = ensureDependencies('api', path.join(ROOT_DIR, 'api'))
  ensureDependencies('web', path.join(ROOT_DIR, 'web'))

  // Aloca portas livres (reutilizando portas desta copia quando disponiveis)
  const reserved = new Set()
  const runningDbPort = getRunningComposeDbPort()
  let dbPort = runningDbPort
  if (!dbPort) {
    if (prevState?.dbPort && (await isPortFree(prevState.dbPort))) {
      dbPort = prevState.dbPort
      reserved.add(dbPort)
    } else {
      dbPort = await findFreePort(5432, reserved)
    }
  } else {
    reserved.add(dbPort)
  }

  let apiPort
  if (prevState?.apiPort && !reserved.has(prevState.apiPort) && (await isPortFree(prevState.apiPort))) {
    apiPort = prevState.apiPort
    reserved.add(apiPort)
  } else {
    apiPort = await findFreePort(4000, reserved)
  }

  let webPort
  if (prevState?.webPort && !reserved.has(prevState.webPort) && (await isPortFree(prevState.webPort))) {
    webPort = prevState.webPort
    reserved.add(webPort)
  } else {
    webPort = await findFreePort(5173, reserved)
  }

  const databaseUrl = `postgresql://${DB_USER}:${DB_PASSWORD}@localhost:${dbPort}/${DB_NAME}`
  const apiUrl = `http://localhost:${apiPort}`
  const webUrl = `http://localhost:${webPort}`
  const corsOrigin = `http://localhost:${webPort},http://127.0.0.1:${webPort}`

  // Sobe Postgres isolado desta copia
  console.log(`[up] Subindo Postgres (${COMPOSE_PROJECT}, porta ${dbPort}, banco ${DB_NAME})...`)
  runSync(
    'docker',
    ['compose', '-p', COMPOSE_PROJECT, '-f', path.join(ROOT_DIR, 'docker-compose.yml'), 'up', '-d', '--wait'],
    {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        DB_PORT: String(dbPort),
        POSTGRES_DB: DB_NAME,
        POSTGRES_USER: DB_USER,
        POSTGRES_PASSWORD: DB_PASSWORD,
      },
    },
  )

  const apiDir = path.join(ROOT_DIR, 'api')
  const webDir = path.join(ROOT_DIR, 'web')
  const prismaBin = binPath(apiDir, 'prisma')
  const tsxBin = binPath(apiDir, 'tsx')
  const viteBin = binPath(webDir, 'vite')

  const apiEnv = {
    ...process.env,
    NODE_ENV: 'development',
    DATABASE_URL: databaseUrl,
    PORT: String(apiPort),
    CORS_ORIGIN: corsOrigin,
    JWT_SECRET: process.env.JWT_SECRET || 'dev-secret',
    AI_MODE: process.env.AI_MODE || 'fake',
    OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
    UPLOAD_DIR,
    TRIAGE_INTERVAL_MS: process.env.TRIAGE_INTERVAL_MS || '2000',
  }

  const prismaClientDir = path.join(apiDir, 'node_modules', '.prisma', 'client')
  if (apiInstalled || !fs.existsSync(prismaClientDir)) {
    console.log('[up] Gerando Prisma Client...')
    runSync(prismaBin, ['generate'], { cwd: apiDir, env: apiEnv })
  }

  console.log('[up] Aplicando migrations...')
  runSync(prismaBin, ['migrate', 'deploy'], { cwd: apiDir, env: apiEnv })

  console.log('[up] Executando seed idempotente...')
  runSync(tsxBin, ['prisma/seed.ts'], { cwd: apiDir, env: apiEnv })

  // Sobe API, worker e front como processos separados
  const apiLog = path.join(LOGS_DIR, 'api.log')
  const workerLog = path.join(LOGS_DIR, 'worker.log')
  const webLog = path.join(LOGS_DIR, 'web.log')

  const apiPid = spawnDetached(tsxBin, ['src/main.ts'], {
    cwd: apiDir,
    env: apiEnv,
    logPath: apiLog,
  })

  const workerPid = spawnDetached(tsxBin, ['src/jobs/triage-worker.ts'], {
    cwd: apiDir,
    env: apiEnv,
    logPath: workerLog,
  })

  const webEnv = {
    ...process.env,
    VITE_API_URL: apiUrl,
    VITE_PORT: String(webPort),
  }

  const webPid = spawnDetached(viteBin, ['--host', '0.0.0.0', '--port', String(webPort), '--strictPort'], {
    cwd: webDir,
    env: webEnv,
    logPath: webLog,
  })

  writeState({
    copyId: COPY_ID,
    rootDir: ROOT_DIR,
    composeProject: COMPOSE_PROJECT,
    dbName: DB_NAME,
    dbPort,
    apiPort,
    webPort,
    databaseUrl,
    apiUrl,
    webUrl,
    uploadDir: UPLOAD_DIR,
    pids: {
      api: apiPid,
      worker: workerPid,
      web: webPid,
    },
  })

  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/health`, {
      label: 'API',
      checkPid: apiPid,
      logPath: apiLog,
    })
    await waitForHttp(`http://127.0.0.1:${webPort}`, {
      label: 'Front',
      checkPid: webPid,
      logPath: webLog,
    })
    await sleep(500)
    if (!isProcessAlive(workerPid)) {
      throw new Error(`Worker encerrou inesperadamente.\n--- Log (${workerLog}) ---\n${tailLog(workerLog)}`)
    }
  } catch (err) {
    await stopProcessGroup(webPid)
    await stopProcessGroup(workerPid)
    await stopProcessGroup(apiPid)
    throw err
  }

  console.log('')
  console.log(`Balcao no ar! (copia ${COPY_ID})`)
  console.log(`  API:    ${apiUrl}`)
  console.log(`  Front:  ${webUrl}`)
  console.log(`  Banco:  ${databaseUrl}`)
  console.log(`  Anexos: ${UPLOAD_DIR}`)
  console.log('')
}

main().catch((err) => {
  console.error('[up] Erro:', err.message)
  process.exit(1)
})
