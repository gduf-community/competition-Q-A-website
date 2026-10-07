import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : /\.[cm]?[jt]sx?$/.test(file) ? [file] : [];
  });
}
export function edges(file, text) {
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const imports = [];
  function add(node, value, typeOnly = false, names = [], hasTypes = typeOnly) {
    imports.push({ value, typeOnly, names, hasTypes, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1 });
  }
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node.exportClause;
      const bindings = ts.isImportDeclaration(node) ? clause?.namedBindings : clause;
      const elements = bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) ? bindings.elements : [];
      const typeOnly = node.isTypeOnly || clause?.isTypeOnly ||
        (!clause?.name && elements.length > 0 && elements.every(item => item.isTypeOnly));
      const names = elements.map(item => (item.propertyName ?? item.name).text);
      if (clause?.name) names.push("default");
      if (bindings && ts.isNamespaceImport(bindings)) names.push("*");
      add(node, node.moduleSpecifier.text, Boolean(typeOnly), names, Boolean(typeOnly || elements.some(item => item.isTypeOnly)));
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require")) && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
      add(node, node.arguments[0].text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      add(node, node.argument.literal.text, true);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const directive = value => ast.statements.some(node => ts.isExpressionStatement(node) && ts.isStringLiteral(node.expression) && node.expression.text === value);
  return { imports, client: directive("use client"), action: directive("use server") };
}
export function resolve(root, file, value) {
  const base = value.startsWith("@/") ? path.join(root, value.slice(2)) : value.startsWith(".") ? path.resolve(path.dirname(file), value) : null;
  if (!base) return null;
  return [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]
    .find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) ?? null;
}
