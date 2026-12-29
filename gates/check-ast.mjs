import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function walkFiles(dir, exts, results = []) {
  if (!fs.existsSync(dir)) return results
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.balcao') continue
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walkFiles(fullPath, exts, results)
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath)
    }
  }
  return results
}

function resolveRelativeTarget(rootDir, filePath, specifier) {
  if (!specifier.startsWith('.')) return null
  const resolved = path.resolve(path.dirname(filePath), specifier)
  return toPosix(path.relative(rootDir, resolved))
}

function extractModuleSpecifiers(sourceFile) {
  const specifiers = []

  function visit(node) {
    // import ... from 'spec' / import type ... from 'spec' / import 'spec'
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text)
    }
    // export ... from 'spec' / export type ... from 'spec'
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text)
    }
    // import x = require('spec')
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text)
    }
    // type X = import('spec').Foo
    else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text)
    }
    // import('spec') or require('spec')
    else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const arg = node.arguments[0]
      if (ts.isStringLiteralLike(arg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
        if (isDynamicImport || isRequire) {
          specifiers.push(arg.text)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return specifiers
}

function hasProcessEnvAccess(sourceFile) {
  let found = false

  function isProcessExpr(expr) {
    if (ts.isIdentifier(expr) && expr.text === 'process') return true
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      (expr.expression.text === 'globalThis' || expr.expression.text === 'global') &&
      expr.name.text === 'process'
    ) {
      return true
    }
    return false
  }

  function visit(node) {
    if (found) return

    // process.env / globalThis.process.env
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'env' && isProcessExpr(node.expression)) {
      found = true
      return
    }
    // process['env']
    if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'env' &&
      isProcessExpr(node.expression)
    ) {
      found = true
      return
    }
    // const { env } = process
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isProcessExpr(node.initializer)
    ) {
      for (const el of node.name.elements) {
        const propName = el.propertyName
          ? ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)
            ? el.propertyName.text
            : ''
          : ts.isIdentifier(el.name)
            ? el.name.text
            : ''
        if (propName === 'env') {
          found = true
          return
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return found
}

function hasImportMetaEnvAccess(sourceFile) {
  let found = false

  function isImportMeta(expr) {
    return ts.isMetaProperty(expr) && expr.keywordToken === ts.SyntaxKind.ImportKeyword && expr.name.text === 'meta'
  }

  function visit(node) {
    if (found) return

    // import.meta.env
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'env' && isImportMeta(node.expression)) {
      found = true
      return
    }
    // import.meta['env']
    if (
      ts.isElementAccessExpression(node) &&
      node.argumentExpression &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'env' &&
      isImportMeta(node.expression)
    ) {
      found = true
      return
    }
    // const { env } = import.meta
    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isImportMeta(node.initializer)
    ) {
      for (const el of node.name.elements) {
        const propName = el.propertyName
          ? ts.isIdentifier(el.propertyName) || ts.isStringLiteralLike(el.propertyName)
            ? el.propertyName.text
            : ''
          : ts.isIdentifier(el.name)
            ? el.name.text
            : ''
        if (propName === 'env') {
          found = true
          return
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return found
}

function matchesPackage(spec, pkgName) {
  return spec === pkgName || spec.startsWith(`${pkgName}/`)
}

const FORBIDDEN_LOCAL_ADDR_REGEX = /(?:localhost|127\.0\.0\.1):(?:4000|5173)\b|\/tmp\/balcao\b/i

function hasHardcodedLocalAddress(sourceFile) {
  let found = false

  function checkText(text) {
    if (FORBIDDEN_LOCAL_ADDR_REGEX.test(text)) {
      found = true
    }
  }

  function visit(node) {
    if (found) return
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      checkText(node.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return found
}

export function runAstChecks(rootDir) {
  const violations = []
  const exts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']
  const apiFiles = walkFiles(path.join(rootDir, 'api', 'src'), exts)
  const webFiles = walkFiles(path.join(rootDir, 'web'), exts).filter((f) => {
    const rel = toPosix(path.relative(rootDir, f))
    return rel.startsWith('web/src/') || /^web\/[^/]+\.(ts|tsx|js|mjs|cjs)$/.test(rel)
  })

  for (const filePath of [...apiFiles, ...webFiles]) {
    const rel = toPosix(path.relative(rootDir, filePath))
    const code = fs.readFileSync(filePath, 'utf8')
    const scriptKind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sourceFile = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, scriptKind)

    // G5: process.env apenas em api/src/config/; import.meta.env apenas em web/src/config/
    if (rel.startsWith('api/src/') && !rel.startsWith('api/src/config/')) {
      if (hasProcessEnvAccess(sourceFile)) {
        violations.push({ rule: 'G5', file: rel })
      }
    }
    if (rel.startsWith('web/src/') && !rel.startsWith('web/src/config/')) {
      if (hasImportMetaEnvAccess(sourceFile)) {
        violations.push({ rule: 'G5', file: rel })
      }
    }

    // G12: proibe enderecos locais fixos (localhost:4000/5173, /tmp/balcao) fora de config/ e testes
    const isTestFile = rel.endsWith('.test.ts') || rel.endsWith('.test.tsx')
    const isConfigFile = rel.startsWith('api/src/config/') || rel.startsWith('web/src/config/')
    if ((rel.startsWith('api/src/') || rel.startsWith('web/src/')) && !isConfigFile && !isTestFile) {
      if (hasHardcodedLocalAddress(sourceFile)) {
        violations.push({ rule: 'G12', file: rel })
      }
    }

    const specifiers = extractModuleSpecifiers(sourceFile)
    for (const spec of specifiers) {
      const targetRel = resolveRelativeTarget(rootDir, filePath, spec)

      // G4: api/src/http/ nao importa @prisma/client nem api/src/repositories/
      if (rel.startsWith('api/src/http/')) {
        if (matchesPackage(spec, '@prisma/client') || (targetRel && targetRel.startsWith('api/src/repositories/'))) {
          violations.push({ rule: 'G4', file: rel })
        }
      }

      // G6: api/src/services/ nao importa express, multer nem api/src/http/ (incl. import type)
      if (rel.startsWith('api/src/services/')) {
        if (
          matchesPackage(spec, 'express') ||
          matchesPackage(spec, 'multer') ||
          matchesPackage(spec, '@types/express') ||
          matchesPackage(spec, '@types/multer') ||
          (targetRel && targetRel.startsWith('api/src/http/'))
        ) {
          violations.push({ rule: 'G6', file: rel })
        }
      }

      // G7: openai apenas em api/src/integrations/
      if ((rel.startsWith('api/src/') || rel.startsWith('web/src/')) && !rel.startsWith('api/src/integrations/')) {
        if (matchesPackage(spec, 'openai')) {
          violations.push({ rule: 'G7', file: rel })
        }
      }

      // G8: web/ nao importa nada de api/ (incl. import type)
      if (rel.startsWith('web/')) {
        if ((targetRel && targetRel.startsWith('api/')) || spec.startsWith('api/')) {
          violations.push({ rule: 'G8', file: rel })
        }
      }

      // G11: api/src/domain/ e puro e nao importa camadas externas nem infraestrutura
      if (rel.startsWith('api/src/domain/')) {
        const forbiddenLayer =
          targetRel &&
          /^api\/src\/(http|services|repositories|integrations|jobs|config)\//.test(targetRel)
        const forbiddenPkg =
          matchesPackage(spec, 'express') ||
          matchesPackage(spec, 'multer') ||
          matchesPackage(spec, '@types/express') ||
          matchesPackage(spec, '@types/multer') ||
          matchesPackage(spec, '@prisma/client') ||
          matchesPackage(spec, 'openai')
        if (forbiddenLayer || forbiddenPkg) {
          violations.push({ rule: 'G11', file: rel })
        }
      }
    }
  }

  return violations
}
