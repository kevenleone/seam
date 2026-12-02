export interface Symbol {
    column: number;
    detail: string;
    line: number;
    name: string;
}

const PATTERNS: Record<string, RegExp[]> = {
    go: [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, /^\s*type\s+([A-Za-z_]\w*)\s+(\w+)/],
    js: [
        /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/,
        /^\s*(?:export\s+)?(const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
    ],
    md: [/^(#{1,6})\s+(.+?)\s*#*$/],
    py: [/^\s*(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)/],
    rs: [
        /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|mod|type|union|macro_rules!)\s*([A-Za-z_]\w*)/,
        /^\s*(impl)(?:<[^>]*>)?\s+([^{]+?)\s*(?:\{|$)/,
    ],
};

const FAMILY: Record<string, string> = {
    cjs: 'js',
    cts: 'js',
    go: 'go',
    js: 'js',
    jsx: 'js',
    markdown: 'md',
    md: 'md',
    mdx: 'md',
    mjs: 'js',
    mts: 'js',
    py: 'py',
    pyi: 'py',
    rs: 'rs',
    ts: 'js',
    tsx: 'js',
};

/** A file's outline by pattern, until language servers provide the real one. */
export function symbolsOf(path: string, text: string): Symbol[] {
    const family = FAMILY[path.split('.').pop()?.toLowerCase() ?? ''];
    const patterns = family ? PATTERNS[family] : undefined;

    if (!patterns) {
        return [];
    }

    const symbols: Symbol[] = [];
    let fenced = false;

    text.split('\n').forEach((line, index) => {
        if (family === 'md' && line.trimStart().startsWith('```')) {
            fenced = !fenced;
        }

        if (fenced) {
            return;
        }

        for (const pattern of patterns) {
            const match = pattern.exec(line);

            if (!match) {
                continue;
            }

            const [detail, name] =
                family === 'go' && match.length === 3 && pattern.source.includes('type')
                    ? [match[2], match[1]]
                    : family === 'go'
                      ? ['func', match[1]]
                      : [match[1], match[2]];

            symbols.push({
                column: Math.max(1, line.indexOf(name.trim()) + 1),
                detail: family === 'md' ? `h${detail.length}` : detail,
                line: index + 1,
                name: name.trim(),
            });
            break;
        }
    });

    return symbols;
}
