import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = fs.realpathSync(path.resolve(__dirname, '..'))
const RUNTIME_DIR = path.join(ROOT_DIR, '.balcao')
const STATE_PATH = path.join(RUNTIME_DIR, 'state.json')

const COPY_ID = crypto.createHash('sha256').update(ROOT_DIR).digest('hex').slice(0, 8)
const DEFAULT_COMPOSE_PROJECT = `balcao-${COPY_ID}`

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

async function stopProcessGroup(pid, label) {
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

  console.log(`[down] Encerrando ${label} (pid ${pid})...`)
  sendSignal('SIGTERM')
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return
    await sleep(150)
  }
  sendSignal('SIGKILL')
  await sleep(200)
}

function readState() {
  if (!fs.existsSync(STATE_PATH)) return null
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
  } catch {
    return null
  }
}

async function main() {
  const state = readState()
  const composeProject = state?.composeProject || DEFAULT_COMPOSE_PROJECT

  if (state?.pids) {
    await stopProcessGroup(state.pids.web, 'front')
    await stopProcessGroup(state.pids.worker, 'worker')
    await stopProcessGroup(state.pids.api, 'API')
  }

  console.log(`[down] Derrubando container Postgres (${composeProject})...`)
  const res = spawnSync(
    'docker',
    ['compose', '-p', composeProject, '-f', path.join(ROOT_DIR, 'docker-compose.yml'), 'down'],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit',
    },
  )

  if (res.status !== 0) {
    throw new Error(`Falha ao derrubar docker compose do projeto ${composeProject}`)
  }

  if (state) {
    state.pids = {}
    fs.writeFileSync(STATE_PATH, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  }

  console.log(`[down] Copia ${COPY_ID} encerrada sem afetar outras copias.`)
}

main().catch((err) => {
  console.error('[down] Erro:', err.message)
  process.exit(1)
})
