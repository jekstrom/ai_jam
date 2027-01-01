/**
 * ESLint rule for per-tick dice code. Checks functions marked with the comment
 * @hotpath, and fails if a configured hot-path function is missing or unmarked,
 * so deleting the marker cannot silently disable the check.
 */
const ALLOCATING_METHODS = new Set([
  'map', 'filter', 'flatMap', 'flat', 'reduce', 'reduceRight', 'slice', 'splice',
  'concat', 'bind', 'toArray', 'from', 'of', 'keys', 'values', 'entries',
  'split', 'join', 'toString', 'toFixed', 'assign', 'clone', 'toReversed', 'toSorted', 'toSpliced', 'with',
]);
const RAPIER_READS = new Set(['translation', 'rotation', 'linvel', 'angvel']);

function functionName(node) {
  if (node.type === 'FunctionDeclaration' && node.id) return node.id.name;
  const p = node.parent;
  if (!p) return null;
  if ((p.type === 'MethodDefinition' || p.type === 'Property' || p.type === 'PropertyDefinition') && p.key) {
    return p.key.name ?? p.key.value ?? null;
  }
  if (p.type === 'VariableDeclarator' && p.id.type === 'Identifier') return p.id.name;
  return null;
}

function className(node) {
  for (let p = node.parent; p; p = p.parent) {
    if ((p.type === 'ClassDeclaration' || p.type === 'ClassExpression') && p.id) return p.id.name;
  }
  return null;
}

export const noHotpathAllocations = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow heap allocations in per-tick functions marked @hotpath' },
    schema: [{ type: 'object', properties: { required: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } }, additionalProperties: false }],
    messages: {
      allocation: 'Hot path {{name}} allocates ({{what}}). Write into a preallocated buffer or move this work out of the per-tick path.',
      missing: 'Required hot-path function {{name}} must exist and be marked with an @hotpath comment.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    const found = new Set();

    const isHot = (node) => {
      const candidates = [node];
      let p = node.parent;
      while (p && (p.type === 'MethodDefinition' || p.type === 'PropertyDefinition' || p.type === 'VariableDeclarator' || p.type === 'VariableDeclaration' || p.type === 'ExportNamedDeclaration')) {
        candidates.push(p);
        p = p.parent;
      }
      return candidates.some((c) => source.getCommentsBefore(c).some((comment) => comment.value.includes('@hotpath')));
    };

    function check(fn) {
      const name = functionName(fn) ?? '<anonymous>';
      const report = (node, what) => context.report({ node, messageId: 'allocation', data: { name, what } });

      const visit = (node) => {
        if (!node || typeof node.type !== 'string') return;
        switch (node.type) {
          case 'NewExpression':
            report(node, 'new');
            break;
          case 'ArrayExpression':
            report(node, 'array literal');
            break;
          case 'ObjectExpression':
            report(node, 'object literal');
            break;
          case 'ArrowFunctionExpression':
          case 'FunctionExpression':
          case 'FunctionDeclaration':
            report(node, 'nested function');
            break;
          case 'SpreadElement':
            report(node, 'spread');
            break;
          case 'TemplateLiteral':
            report(node, 'template string');
            break;
          case 'ForOfStatement':
          case 'ForInStatement':
            report(node, node.type === 'ForOfStatement' ? 'for...of iterator' : 'for...in');
            break;
          case 'ArrayPattern':
          case 'ObjectPattern':
            report(node, 'destructuring');
            break;
          case 'CallExpression': {
            const c = node.callee;
            if (c.type === 'MemberExpression' && !c.computed && c.property) {
              const method = c.property.name;
              if (ALLOCATING_METHODS.has(method)) report(node, method + '()');
              if (method === 'subarray' || method === 'clone') report(node, method + '()');
              if (RAPIER_READS.has(method) && node.arguments.length === 0) report(node, method + '() without a target');
            }
            break;
          }
        }
        const keys = source.visitorKeys[node.type] ?? [];
        for (const key of keys) {
          if (key === 'typeAnnotation' || key === 'returnType' || key === 'typeParameters' || key === 'typeArguments') continue;
          const child = node[key];
          if (Array.isArray(child)) {
            for (const item of child) visit(item);
          } else if (child && typeof child === 'object') {
            visit(child);
          }
        }
      };
      for (const param of fn.params) visit(param);
      visit(fn.body);
    }

    const visitFunction = (node) => {
      if (!isHot(node)) return;
      const name = functionName(node);
      const cls = className(node);
      found.add(cls ? cls + '.' + name : name);
      check(node);
    };

    return {
      FunctionDeclaration: visitFunction,
      FunctionExpression: visitFunction,
      ArrowFunctionExpression: visitFunction,
      'Program:exit'(program) {
        const options = context.options[0] ?? {};
        const required = options.required ?? {};
        const file = context.filename.replaceAll('\\', '/');
        for (const [suffix, names] of Object.entries(required)) {
          if (!file.endsWith('/' + suffix)) continue;
          for (const name of names) {
            if (!found.has(name)) context.report({ node: program, messageId: 'missing', data: { name } });
          }
        }
      },
    };
  },
};

export default { rules: { 'no-hotpath-allocations': noHotpathAllocations } };
