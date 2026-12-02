import type { HoverInfo } from './intelligence';

type Highlighter = typeof import('../../../../src/lib/highlight');

let highlighter: null | Promise<Highlighter> = null;

const ENTITIES: Record<string, string> = {
    '&#39;': "'",
    '&amp;': '&',
    '&gt;': '>',
    '&lt;': '<',
    '&nbsp;': ' ',
    '&quot;': '"',
};

/** Colours a code block once Seam's highlighter has loaded; until then it stays plain text. */
export function colour(target: HTMLElement, code: string, path: string, language?: string): void {
    highlighter ??= import('../../../../src/lib/highlight');
    void highlighter.then(({ highlightLines, languageFor }) => {
        const name = (language && languageFor(`x.${language}`)) || languageFor(path);

        if (name) {
            // highlight.js escapes the text it is given.
            target.innerHTML = highlightLines(code.split('\n'), name).join('\n');
        }
    });
}

/**
 * The card shown on hover and beside a completion: what the symbol is, its signature in the
 * file's own colours, its documentation as Markdown, and where it is defined.
 */
export function hoverCard(info: HoverInfo, path: string): HTMLElement {
    const card = element('div', 'hover-card');
    const { kind, signature } = splitKind(info.signature);

    if (signature) {
        const head = element('div', 'hover-signature');

        if (kind) {
            const badge = element('span', 'hover-kind', kind);

            badge.dataset.kind = kindFamily(kind);
            head.append(badge);
        }

        signature.split(/\n\s*\n/).forEach((overload) => {
            const code = element('pre', 'hover-code');

            code.textContent = overload.trim();
            colour(code, overload.trim(), path);
            head.append(code);
        });
        card.append(head);
    }

    const notes = [info.documentation, ...info.tags].filter(Boolean).join('\n\n');

    if (notes.trim()) {
        const docs = element('div', 'hover-docs');

        renderMarkdown(docs, notes, path);
        card.append(docs);
    }

    if (info.definition?.path) {
        const footer = element('div', 'hover-footer');

        footer.append(
            element('span', 'hover-where', `${info.definition.path}:${info.definition.line}`),
            element('kbd', '', 'F12'),
            element('kbd', '', '⌘-click'),
        );
        card.append(footer);
    }

    return card;
}

/** Turns `\_` and `&lt;` back into what they stand for. */
function decode(text: string): string {
    return text
        .replace(/&(?:lt|gt|amp|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
        .replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, '$1');
}

function element(tag: string, className: string, text?: string): HTMLElement {
    const node = document.createElement(tag);

    node.className = className;

    if (text !== undefined) {
        node.textContent = text;
    }

    return node;
}

function inline(target: HTMLElement, text: string): void {
    const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
    let last = 0;

    for (const match of text.matchAll(pattern)) {
        const token = match[0];

        target.append(decode(text.slice(last, match.index)));

        if (token.startsWith('`')) {
            target.append(element('code', '', token.slice(1, -1)));
        } else if (token.startsWith('**')) {
            target.append(element('strong', '', decode(token.slice(2, -2))));
        } else {
            target.append(
                element('span', 'hover-link', decode(token.slice(1, token.indexOf(']')))),
            );
        }

        last = match.index + token.length;
    }

    target.append(decode(text.slice(last)));
}

function kindFamily(kind: string): string {
    if (/function|method|constructor/.test(kind)) {
        return 'function';
    }

    if (/class|interface|type|enum|struct|module|alias/.test(kind)) {
        return 'type';
    }

    return 'value';
}

/** Enough Markdown for documentation: fenced code, paragraphs, lists, headings and inline code. */
function renderMarkdown(target: HTMLElement, markdown: string, path: string): void {
    const parts = markdown.split(/^```([\w-]*)\n([\s\S]*?)^```\s*$/m);

    for (let index = 0; index < parts.length; index += 3) {
        for (const block of parts[index].split(/\n\s*\n/)) {
            const lines = block.split('\n').filter((line) => !/^\s*(---|\*\*\*)\s*$/.test(line));

            if (!lines.join('').trim()) {
                continue;
            }

            if (lines.every((line) => /^\s*[-*+]\s+/.test(line))) {
                const list = element('ul', '');

                lines.forEach((line) => {
                    const item = element('li', '');

                    inline(item, line.replace(/^\s*[-*+]\s+/, ''));
                    list.append(item);
                });
                target.append(list);
                continue;
            }

            const heading = /^#{1,6}\s+(.*)$/.exec(lines[0]);
            const paragraph = element(heading ? 'h4' : 'p', '');

            inline(paragraph, heading ? heading[1] : lines.map((line) => line.trim()).join(' '));
            target.append(paragraph);
        }

        const code = parts[index + 2];

        if (code !== undefined && code.trim()) {
            const block = element('pre', 'hover-code hover-block');

            block.textContent = code.trimEnd();
            colour(block, code.trimEnd(), path, parts[index + 1]);
            target.append(block);
        }
    }
}

/** Pulls a leading "(function)" or "(method)" out of a signature, as the servers write it. */
function splitKind(signature: string): { kind: null | string; signature: string } {
    const match = /^\s*\(([\w ]+)\)\s*/.exec(signature);

    return match
        ? { kind: match[1], signature: signature.slice(match[0].length) }
        : { kind: null, signature };
}
