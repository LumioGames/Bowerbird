import path from 'node:path'
import ts from 'typescript'
import { slots, templateKey } from '../../packages/schema/src/message-syntax.js'

type Entry = { location: string, used: boolean }
type Usage = { file: string, location: string, key: string, from?: string }

function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

/** Paths are repo-relative. Parse source without executing application or plugin code. */
export function checkDictionaries(files: Map<string, string>, exempt = new Set<string>()) {
  const dictionaries = new Map<string, Map<string, Entry>>()
  const usages: Usage[] = []
  const problems: string[] = []
  for (const [file, source] of files) {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
    const at = (node: ts.Node) => file + ':' + (sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1)
    let from: string | undefined
    let bareImport: ts.ImportDeclaration | undefined
    const firstUsage = usages.length
    const exports = new Map<string, ts.Expression>()
    for (const stmt of sf.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const bindings = stmt.importClause?.namedBindings
        if (bindings && ts.isNamedImports(bindings) && bindings.elements.some(e =>
          e.name.text === 'msg' && (!e.propertyName || e.propertyName.text === 'msg'))) {
          from = stmt.moduleSpecifier.text
          if (from === '@bowerbird/schema') bareImport = stmt
        }
      }
      if (ts.isVariableStatement(stmt) && stmt.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const d of stmt.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer) exports.set(d.name.text, unwrap(d.initializer))
        }
      }
    }

    const tag = exports.get('msg')
    if (tag && ts.isCallExpression(tag) && tag.expression.getText(sf) === 'createMessageTag') {
      const en = exports.get('en')
      if (!en || !ts.isObjectLiteralExpression(en) || tag.arguments[0]?.getText(sf) !== 'en') {
        problems.push(at(tag) + ' 需要 export const en = {...} 和 createMessageTag(en)')
      } else {
        const entries = new Map<string, Entry>()
        dictionaries.set(file, entries)
        for (const prop of en.properties) {
          const location = at(prop)
          if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name))
            || !ts.isStringLiteralLike(prop.initializer)) {
            problems.push(location + ' 词条必须是静态字符串 ' + prop.getText(sf))
            continue
          }
          const key = prop.name.text
          entries.set(key, { location, used: false })
          const before = slots(key), after = slots(prop.initializer.text)
          for (const id of before) if (!after.includes(id)) problems.push(`${location} 「${key}」英文缺少占位符 {${id}}`)
          for (const id of after) if (!before.includes(id)) problems.push(`${location} 「${key}」英文多出占位符 {${id}}`)
        }
      }
    }

    function visit(node: ts.Node) {
      if (ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === 'msg') {
        const t = node.template
        const parts = ts.isNoSubstitutionTemplateLiteral(t) ? [t.text] : [t.head.text, ...t.templateSpans.map(s => s.literal.text)]
        usages.push({ file, location: at(node), key: templateKey(parts), from })
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    if (bareImport && usages.length === firstUsage && !exempt.has(file)) {
      problems.push(at(bareImport) + ' 引入裸标签 msg，需从词典引入')
    }
  }

  for (const { file, location, key, from } of usages) {
    const label = `${location} 「${key}」`
    if (from === '@bowerbird/schema') {
      if (!exempt.has(file)) problems.push(label + ' 使用裸标签 msg，需从词典引入')
      continue
    }
    const resolved = from && ts.resolveModuleName(from, file, { moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true }, { fileExists: name => files.has(name), readFile: name => files.get(name) }).resolvedModule
    const target = resolved && path.normalize(resolved.resolvedFileName)
    const entries = target && dictionaries.get(target)
    if (!entries) {
      problems.push(label + ' 找不到 msg 词典 ' + (from ?? '（缺少具名导入）'))
      continue
    }
    const entry = entries.get(key)
    if (entry) entry.used = true
    else problems.push(label + ' 缺少英文词条 ' + target)
  }
  for (const entries of dictionaries.values()) {
    for (const [key, entry] of entries) if (!entry.used) problems.push(`${entry.location} 「${key}」过期词条，无源文件使用`)
  }
  return problems
}
