import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runAstChecks } from '../gates/check-ast.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = fs.realpathSync(path.resolve(__dirname, '..'))

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function normalizeRel(filePath, baseDir = ROOT_DIR) {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath)
  return toPosix(path.relative(ROOT_DIR, abs))
}

function binPath(dir, name) {
  return path.join(dir, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name)
}

function runAsync(cmd, args, { cwd }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', (err) => {
      resolve({ status: 1, stdout, stderr: `${stderr}\n${err.message}` })
    })
    child.on('close', (code) => {
      resolve({ status: code ?? 1, stdout, stderr })
    })
  })
}

function extractJson(text) {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1))
      } catch {
        // fallback to array
      }
    }
    const arrStart = trimmed.indexOf('[')
    const arrEnd = trimmed.lastIndexOf(']')
    if (arrStart !== -1 && arrEnd > arrStart) {
      try {
        return JSON.parse(trimmed.slice(arrStart, arrEnd + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

async function checkG1Target(target) {
  const violations = []
  const tscBin = binPath(target.dir, 'tsc')
  const res = await runAsync(tscBin, ['--noEmit', '--pretty', 'false'], { cwd: target.dir })
  if (res.status !== 0) {
    const output = `${res.stdout}\n${res.stderr}`
    const regex = /^([^\s(][^(\r\n]*?)\(\d+,\d+\):\s+error\s+TS\d+:/gm
    let matched = false
    let m
    while ((m = regex.exec(output)) !== null) {
      matched = true
      violations.push({ rule: 'G1', file: normalizeRel(m[1].trim(), target.dir) })
    }
    if (!matched) {
      violations.push({ rule: 'G1', file: `${target.label}/tsconfig.json` })
    }
  }
  return violations
}

async function checkG2Lint() {
  const violations = []
  const eslintBin = binPath(ROOT_DIR, 'eslint')
  const res = await runAsync(
    eslintBin,
    ['--config', path.join(ROOT_DIR, 'eslint.config.mjs'), '--max-warnings=0', '--format', 'json', 'api/src', 'web/src'],
    { cwd: ROOT_DIR },
  )

  const parsed = extractJson(res.stdout)
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if ((entry.errorCount || 0) > 0 || (entry.warningCount || 0) > 0) {
        violations.push({ rule: 'G2', file: normalizeRel(entry.filePath) })
      }
    }
  } else if (res.status !== 0) {
    violations.push({ rule: 'G2', file: 'eslint.config.mjs' })
  }

  return violations
}

async function checkG3UnitTests() {
  const violations = []
  const apiDir = path.join(ROOT_DIR, 'api')
  const vitestBin = binPath(apiDir, 'vitest')
  const reportFile = path.join(os.tmpdir(), `balcao-vitest-${process.pid}-${Date.now()}.json`)
  const res = await runAsync(vitestBin, ['run', '--reporter=json', `--outputFile=${reportFile}`], { cwd: apiDir })

  let reportText = res.stdout
  if (fs.existsSync(reportFile)) {
    try {
      reportText = fs.readFileSync(reportFile, 'utf8')
    } finally {
      fs.rmSync(reportFile, { force: true })
    }
  }

  if (res.status !== 0) {
    const parsed = extractJson(reportText)
    let matched = false
    if (parsed && Array.isArray(parsed.testResults)) {
      for (const suite of parsed.testResults) {
        if (suite.status === 'failed' && suite.name) {
          matched = true
          violations.push({ rule: 'G3', file: normalizeRel(suite.name, apiDir) })
        }
      }
    }
    if (!matched) {
      const combined = `${res.stdout}\n${res.stderr}`
      const regex = /((?:api\/)?src\/[^\s:'")]+?\.test\.ts)/g
      let m
      while ((m = regex.exec(combined)) !== null) {
        matched = true
        const raw = m[1].startsWith('api/') ? m[1] : `api/${m[1]}`
        violations.push({ rule: 'G3', file: raw })
      }
    }
    if (!matched) {
      violations.push({ rule: 'G3', file: 'api/vitest.config.mts' })
    }
  }

  return violations
}

async function checkDepCruiser() {
  const violations = []
  const depcruiseBin = binPath(ROOT_DIR, 'depcruise')
  const res = await runAsync(
    depcruiseBin,
    ['--config', path.join(ROOT_DIR, 'gates', 'depcruiser.config.cjs'), '--output-type', 'json', 'api/src', 'web/src'],
    { cwd: ROOT_DIR },
  )

  const parsed = extractJson(res.stdout)
  const list = parsed?.summary?.violations
  if (Array.isArray(list)) {
    for (const v of list) {
      const ruleName = v.rule?.name || ''
      const match = ruleName.match(/^(G\d+)/)
      if (!match) continue
      const ruleId = match[1]
      if (ruleId === 'G9' && Array.isArray(v.cycle) && v.cycle.length > 0) {
        violations.push({ rule: 'G9', file: toPosix(v.from) })
        for (const node of v.cycle) {
          const item = typeof node === 'string' ? node : node?.name
          if (item) violations.push({ rule: 'G9', file: toPosix(item) })
        }
      } else if (v.from) {
        violations.push({ rule: ruleId, file: toPosix(v.from) })
      }
    }
  } else if (res.status !== 0) {
    violations.push({ rule: 'G9', file: 'gates/depcruiser.config.cjs' })
  }

  return violations
}

async function checkG10Target(target) {
  const violations = []
  const knipBin = binPath(ROOT_DIR, 'knip')
  const res = await runAsync(knipBin, ['--config', target.config, '--reporter', 'json'], { cwd: target.dir })
  const parsed = extractJson(res.stdout)

  if (parsed) {
    // Knip <= 5 format: top-level files array
    if (Array.isArray(parsed.files)) {
      for (const f of parsed.files) {
        const name = typeof f === 'string' ? f : f?.name
        if (name) violations.push({ rule: 'G10', file: normalizeRel(name, target.dir) })
      }
    }
    // Knip 5/6 format: issues array
    if (Array.isArray(parsed.issues)) {
      for (const issue of parsed.issues) {
        const issueFile = issue.file ? normalizeRel(issue.file, target.dir) : `${target.name}/package.json`

        // Knip 6 reports unused files inside issue.files
        if (Array.isArray(issue.files)) {
          for (const unusedFile of issue.files) {
            const name = typeof unusedFile === 'string' ? unusedFile : unusedFile?.name
            if (name) violations.push({ rule: 'G10', file: normalizeRel(name, target.dir) })
          }
        }

        const depLists = [issue.dependencies, issue.devDependencies, issue.optionalPeerDependencies]
        for (const deps of depLists) {
          if (!Array.isArray(deps)) continue
          for (const dep of deps) {
            const depName = typeof dep === 'string' ? dep : dep?.name
            if (depName) {
              violations.push({ rule: 'G10', file: `${target.name}/package.json`, detail: depName })
            }
          }
        }

        const hasUnusedExports =
          (Array.isArray(issue.exports) && issue.exports.length > 0) ||
          (Array.isArray(issue.types) && issue.types.length > 0) ||
          (Array.isArray(issue.nsExports) && issue.nsExports.length > 0) ||
          (Array.isArray(issue.nsTypes) && issue.nsTypes.length > 0) ||
          (Array.isArray(issue.namespaceMembers) && issue.namespaceMembers.length > 0) ||
          (Array.isArray(issue.duplicates) && issue.duplicates.length > 0) ||
          (Array.isArray(issue.enumMembers) && issue.enumMembers.length > 0)
        if (hasUnusedExports) {
          violations.push({ rule: 'G10', file: issueFile })
        }
      }
    }
  } else if (res.status !== 0) {
    violations.push({ rule: 'G10', file: `${target.name}/package.json` })
  }

  return violations
}

function ruleOrder(rule) {
  const m = rule.match(/^G(\d+)$/)
  return m ? Number(m[1]) : 999
}

async function runSafe(label, fn) {
  try {
    return await fn()
  } catch (err) {
    console.error(`[gates] Erro inesperado ao executar ${label}:`, err.message)
    return [{ rule: label.startsWith('G') ? label : 'G1', file: 'scripts/gates.mjs' }]
  }
}

async function main() {
  const results = await Promise.all([
    runSafe('G1-api', () => checkG1Target({ dir: path.join(ROOT_DIR, 'api'), label: 'api' })),
    runSafe('G1-web', () => checkG1Target({ dir: path.join(ROOT_DIR, 'web'), label: 'web' })),
    runSafe('G2', checkG2Lint),
    runSafe('G3', checkG3UnitTests),
    runSafe('DEPCRUISER', checkDepCruiser),
    runSafe('AST', () => runAstChecks(ROOT_DIR)),
    runSafe('G10-api', () =>
      checkG10Target({ name: 'api', dir: path.join(ROOT_DIR, 'api'), config: path.join(ROOT_DIR, 'gates', 'knip.api.json') }),
    ),
    runSafe('G10-web', () =>
      checkG10Target({ name: 'web', dir: path.join(ROOT_DIR, 'web'), config: path.join(ROOT_DIR, 'gates', 'knip.web.json') }),
    ),
  ])

  const all = results.flat()

  const uniqueMap = new Map()
  for (const v of all) {
    const line = v.detail ? `${v.rule} ${v.file} ${v.detail}` : `${v.rule} ${v.file}`
    uniqueMap.set(line, { ...v, line })
  }

  const sorted = [...uniqueMap.values()].sort((a, b) => {
    const diff = ruleOrder(a.rule) - ruleOrder(b.rule)
    if (diff !== 0) return diff
    return a.line.localeCompare(b.line)
  })

  if (sorted.length === 0) {
    console.log('Gates: OK (0 violacoes)')
    process.exitCode = 0
    return
  }

  console.log(`Gates: FALHOU (${sorted.length} violacao(oes))`)
  for (const item of sorted) {
    console.log(item.line)
  }
  process.exitCode = 1
}

main()
