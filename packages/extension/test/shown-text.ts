import ts from "typescript";

/** Sentences in a source file: strings and templates with a space in them, and text between tags. */
export function shownText(source: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) return;
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && node.text.includes(" ")) out.push(node.text);
    if (ts.isJsxText(node) && node.text.trim()) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return out;
}
