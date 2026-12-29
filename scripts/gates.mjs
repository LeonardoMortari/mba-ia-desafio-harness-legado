import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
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
        return null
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

function checkG1Typecheck() {
  const violations = []
  const targets = [
    { dir: path.join(ROOT_DIR, 'api'), label: 'api' },
    { dir: path.join(ROOT_DIR, 'web'), label: 'web' },
  ]

  for (const target of targets) {
    const tscBin = binPath(target.dir, 'tsc')
    const res = spawnSync(tscBin, ['--noEmit', '--pretty', 'false'], {
      cwd: target.dir,
      encoding: 'utf8',
    })
    if (res.status !== 0) {
      const output = `${res.stdout || ''}\n${res.stderr || ''}`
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
  }

  return violations
}

function checkG2Lint() {
  const violations = []
  const eslintBin = binPath(ROOT_DIR, 'eslint')
  const res = spawnSync(
    eslintBin,
    ['--config', path.join(ROOT_DIR, 'eslint.config.mjs'), '--max-warnings=0', '--format', 'json', 'api/src', 'web/src'],
    { cwd: ROOT_DIR, encoding: 'utf8' },
  )

  const parsed = extractJson(res.stdout || '')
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

function checkG3UnitTests() {
  const violations = []
  const apiDir = path.join(ROOT_DIR, 'api')
  const vitestBin = binPath(apiDir, 'vitest')
  const res = spawnSync(vitestBin, ['run', '--reporter=json'], {
    cwd: apiDir,
    encoding: 'utf8',
  })

  if (res.status !== 0) {
    const parsed = extractJson(res.stdout || '')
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
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`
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

function checkDepCruiser() {
  const violations = []
  const depcruiseBin = binPath(ROOT_DIR, 'depcruise')
  const res = spawnSync(
    depcruiseBin,
    ['--config', path.join(ROOT_DIR, 'gates', 'depcruiser.config.cjs'), '--output-type', 'json', 'api/src', 'web/src'],
    { cwd: ROOT_DIR, encoding: 'utf8' },
  )

  const parsed = extractJson(res.stdout || '')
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

function checkG10Knip() {
  const violations = []
  const knipBin = binPath(ROOT_DIR, 'knip')
  const targets = [
    { name: 'api', dir: path.join(ROOT_DIR, 'api'), config: path.join(ROOT_DIR, 'gates', 'knip.api.json') },
    { name: 'web', dir: path.join(ROOT_DIR, 'web'), config: path.join(ROOT_DIR, 'gates', 'knip.web.json') },
  ]

  for (const target of targets) {
    const res = spawnSync(knipBin, ['--config', target.config, '--reporter', 'json'], {
      cwd: target.dir,
      encoding: 'utf8',
    })
    const parsed = extractJson(res.stdout || '')
    if (parsed) {
      if (Array.isArray(parsed.files)) {
        for (const f of parsed.files) {
          violations.push({ rule: 'G10', file: normalizeRel(f, target.dir) })
        }
      }
      if (Array.isArray(parsed.issues)) {
        for (const issue of parsed.issues) {
          const issueFile = issue.file ? normalizeRel(issue.file, target.dir) : `${target.name}/package.json`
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
  }

  return violations
}

function ruleOrder(rule) {
  const m = rule.match(/^G(\d+)$/)
  return m ? Number(m[1]) : 999
}

function main() {
  const all = []
  const checks = [
    ['G1', checkG1Typecheck],
    ['G2', checkG2Lint],
    ['G3', checkG3UnitTests],
    ['DEPCRUISER', checkDepCruiser],
    ['AST', () => runAstChecks(ROOT_DIR)],
    ['G10', checkG10Knip],
  ]

  for (const [label, fn] of checks) {
    try {
      const found = fn()
      all.push(...found)
    } catch (err) {
      console.error(`[gates] Erro inesperado ao executar ${label}:`, err.message)
      all.push({ rule: label.startsWith('G') ? label : 'G1', file: 'scripts/gates.mjs' })
    }
  }

  // Deduplica e ordena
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
    process.exit(0)
  }

  console.log(`Gates: FALHOU (${sorted.length} violacao(oes))`)
  for (const item of sorted) {
    console.log(item.line)
  }
  process.exit(1)
}

main()
