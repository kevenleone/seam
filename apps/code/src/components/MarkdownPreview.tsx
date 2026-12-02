import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { type ReactElement, useEffect, useRef, useState } from 'react';

import { colour } from '../editor/hoverCard';
import { api } from '../lib/api';
import { currentView, openFile, stateOf, useCode, watchDocs } from '../lib/store';

const escape = (text: string): string =>
    text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

// Images would need the file read from disk, which the page's policy doesn't allow, so they
// show as their alt text.
const marked = new Marked({
    gfm: true,
    renderer: {
        image: ({ href, text }) =>
            `<span class="md-image" title="${escape(href)}">${escape(text || href)}</span>`,
    },
});

export function isMarkdown(path: string): boolean {
    return /\.(md|markdown|mdx)$/i.test(path);
}

/** The open Markdown file rendered, following its edits and the editor's scroll. */
export function MarkdownPreview({ path }: { path: string }): ReactElement {
    const box = useRef<HTMLDivElement>(null);
    const [html, setHtml] = useState('');
    const entries = useCode((state) => state.entries);

    useEffect(() => {
        let timer = 0;

        const render = (): void => {
            const text = stateOf(path)?.doc.toString() ?? '';

            setHtml(
                DOMPurify.sanitize(marked.parse(text, { async: false }), {
                    FORBID_TAGS: ['form', 'iframe', 'img', 'style'],
                }),
            );
        };

        render();

        const stop = watchDocs((changed) => {
            if (changed === path) {
                window.clearTimeout(timer);
                timer = window.setTimeout(render, 120);
            }
        });

        return () => {
            stop();
            window.clearTimeout(timer);
        };
    }, [path]);

    useEffect(() => {
        box.current
            ?.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')
            .forEach((code) => {
                const language = /language-([\w-]+)/.exec(code.className)?.[1];

                colour(code, code.textContent ?? '', path, language);
            });
    }, [html, path]);

    useEffect(() => {
        const scroller = currentView()?.scrollDOM;

        if (!scroller) {
            return;
        }

        const follow = (): void => {
            const preview = box.current;
            const range = scroller.scrollHeight - scroller.clientHeight;

            if (preview && range > 0) {
                preview.scrollTop =
                    (scroller.scrollTop / range) * (preview.scrollHeight - preview.clientHeight);
            }
        };

        scroller.addEventListener('scroll', follow, { passive: true });

        return () => scroller.removeEventListener('scroll', follow);
    }, [path]);

    const onClick = (event: React.MouseEvent): void => {
        const link = (event.target as HTMLElement).closest('a');
        const href = link?.getAttribute('href');

        if (!link || !href) {
            return;
        }

        event.preventDefault();

        if (/^(https?:|mailto:)/i.test(href)) {
            void api.openLink(href);

            return;
        }

        if (href.startsWith('#')) {
            return;
        }

        const target = resolve(path, decodeURIComponent(href.split('#')[0]));

        if (entries.some((entry) => !entry.dir && entry.path === target)) {
            void openFile(target);
        }
    };

    return (
        <div
            className="md-preview min-h-0 flex-1 overflow-y-auto"
            dangerouslySetInnerHTML={{ __html: html }}
            onClick={onClick}
            ref={box}
        />
    );
}

/** A link's target relative to the folder, from the file that links to it. */
function resolve(from: string, href: string): string {
    const parts = href.startsWith('/') ? [] : from.split('/').slice(0, -1);

    for (const part of href.split('/')) {
        if (part === '..') {
            parts.pop();
        } else if (part && part !== '.') {
            parts.push(part);
        }
    }

    return parts.join('/');
}
