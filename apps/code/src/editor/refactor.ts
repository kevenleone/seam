import { type Extension, Facet, Prec, StateEffect, StateField } from '@codemirror/state';
import {
    EditorView,
    keymap,
    showTooltip,
    type Tooltip,
    ViewPlugin,
    type ViewUpdate,
} from '@codemirror/view';

import type {
    CodeAction,
    IntelligenceHooks,
    Refactorer,
    RenameTarget,
    SignatureInfo,
} from './intelligence';

interface Menu {
    actions: CodeAction[];
    pos: number;
    selected: number;
}

export const providerFacet = Facet.define<Refactorer, null | Refactorer>({
    combine: (values) => values[0] ?? null,
});

const hooksFacet = Facet.define<IntelligenceHooks, IntelligenceHooks | null>({
    combine: (values) => values[0] ?? null,
});

const setRename = StateEffect.define<null | RenameTarget>();
const setMenu = StateEffect.define<Menu | null>();
const setSignature = StateEffect.define<{ info: SignatureInfo; pos: number } | null>();

const renameField = StateField.define<null | RenameTarget>({
    create: () => null,
    provide: (field) =>
        showTooltip.from(field, (target) => (target ? renameTooltip(target) : null)),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setRename)) {
                return effect.value;
            }
        }

        return transaction.docChanged ? null : value;
    },
});

const menuField = StateField.define<Menu | null>({
    create: () => null,
    provide: (field) => showTooltip.from(field, (menu) => (menu ? menuTooltip(menu) : null)),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setMenu)) {
                return effect.value;
            }
        }

        return transaction.docChanged || transaction.selection ? null : value;
    },
});

const signatureField = StateField.define<{ info: SignatureInfo; pos: number } | null>({
    create: () => null,
    provide: (field) =>
        showTooltip.from(field, (shown) =>
            shown ? { above: true, create: () => signatureCard(shown.info), pos: shown.pos } : null,
        ),
    update(value, transaction) {
        for (const effect of transaction.effects) {
            if (effect.is(setSignature)) {
                return effect.value;
            }
        }

        return value && transaction.docChanged
            ? { ...value, pos: transaction.changes.mapPos(value.pos) }
            : value;
    },
});

/** Asks for parameter hints after `(` or `,`, and keeps them current while they show. */
const signaturePlugin = ViewPlugin.fromClass(
    class {
        asked = 0;
        timer = 0;

        constructor(readonly view: EditorView) {}

        async ask(): Promise<void> {
            const provider = this.view.state.facet(providerFacet);

            if (!provider) {
                return;
            }

            const id = ++this.asked;
            const pos = this.view.state.selection.main.head;
            const info = await provider.signature(this.view, pos).catch(() => null);

            if (id !== this.asked || (!info && !this.view.state.field(signatureField, false))) {
                return;
            }

            this.view.dispatch({ effects: setSignature.of(info ? { info, pos } : null) });
        }

        destroy(): void {
            window.clearTimeout(this.timer);
        }

        update(update: ViewUpdate): void {
            const open = update.state.field(signatureField) !== null;
            let typed = false;

            for (const transaction of update.transactions) {
                if (transaction.isUserEvent('input')) {
                    transaction.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
                        const text = inserted.toString();

                        typed ||= text.length <= 2 && /^[(,]/.test(text);
                    });
                }
            }

            if (typed || (open && (update.docChanged || update.selectionSet))) {
                window.clearTimeout(this.timer);
                this.timer = window.setTimeout(() => void this.ask(), typed ? 0 : 120);
            }
        }
    },
);

/** ⇧F12: every use of the symbol under the cursor, in the References panel. */
export function findReferences(view: EditorView): boolean {
    const provider = view.state.facet(providerFacet);
    const hooks = view.state.facet(hooksFacet);

    if (!provider || !hooks) {
        return false;
    }

    const pos = view.state.selection.main.head;
    const word = view.state.wordAt(pos);
    const symbol = word ? view.state.sliceDoc(word.from, word.to) : 'symbol';

    provider
        .references(view, pos)
        .then((found) =>
            found.length
                ? hooks.onReferences(symbol, found)
                : hooks.onNotice(`No references to ${symbol} found.`),
        )
        .catch((error: unknown) => hooks.onNotice(String(error)));

    return true;
}

/** ⌘.: the fixes and refactorings offered where the cursor is, as a menu beside it. */
export function quickFix(view: EditorView): boolean {
    const provider = view.state.facet(providerFacet);
    const hooks = view.state.facet(hooksFacet);

    if (!provider || !hooks) {
        return false;
    }

    const { from, head, to } = view.state.selection.main;

    provider
        .codeActions(view, from, to)
        .then((actions) => {
            if (!actions.length) {
                hooks.onNotice('No quick fixes or refactorings here.');

                return;
            }

            const sorted = [...actions].sort(
                (first, second) => Number(!!second.preferred) - Number(!!first.preferred),
            );

            view.dispatch({ effects: setMenu.of({ actions: sorted, pos: head, selected: 0 }) });
        })
        .catch((error: unknown) => hooks.onNotice(String(error)));

    return true;
}

export function refactorTools(provider: Refactorer, hooks: IntelligenceHooks): Extension {
    return [
        providerFacet.of(provider),
        hooksFacet.of(hooks),
        renameField,
        menuField,
        signatureField,
        signaturePlugin,
        Prec.highest(
            keymap.of([
                { key: 'ArrowDown', run: (view) => moveMenu(view, 1) },
                { key: 'ArrowUp', run: (view) => moveMenu(view, -1) },
                { key: 'Enter', run: chooseSelected },
                { key: 'Escape', run: closePopups },
            ]),
        ),
        keymap.of([
            { key: 'Shift-F12', run: findReferences },
            { key: 'F2', run: renameSymbol },
            { key: 'Mod-.', preventDefault: true, run: quickFix },
            { key: 'Mod-Shift-Space', run: showSignature },
        ]),
    ];
}

/** F2: an inline box over the symbol; Enter renames it everywhere it is used. */
export function renameSymbol(view: EditorView): boolean {
    const provider = view.state.facet(providerFacet);
    const hooks = view.state.facet(hooksFacet);

    if (!provider || !hooks) {
        return false;
    }

    provider
        .prepareRename(view, view.state.selection.main.head)
        .then((target) =>
            typeof target === 'string'
                ? hooks.onNotice(target)
                : view.dispatch({ effects: setRename.of(target) }),
        )
        .catch((error: unknown) => hooks.onNotice(String(error)));

    return true;
}

export function showSignature(view: EditorView): boolean {
    const provider = view.state.facet(providerFacet);

    if (!provider) {
        return false;
    }

    const pos = view.state.selection.main.head;

    void provider
        .signature(view, pos)
        .then((info) => view.dispatch({ effects: setSignature.of(info ? { info, pos } : null) }))
        .catch(() => null);

    return true;
}

function choose(view: EditorView, action: CodeAction): void {
    const hooks = view.state.facet(hooksFacet);

    view.dispatch({ effects: setMenu.of(null) });
    view.focus();
    action
        .run()
        .then((edits) => (edits?.length ? hooks?.onEdits(edits, action.title) : undefined))
        .catch((error: unknown) => hooks?.onNotice(String(error)));
}

function chooseSelected(view: EditorView): boolean {
    const menu = view.state.field(menuField, false);

    if (!menu) {
        return false;
    }

    choose(view, menu.actions[menu.selected]);

    return true;
}

function closePopups(view: EditorView): boolean {
    const effects = [
        view.state.field(menuField, false) ? setMenu.of(null) : null,
        view.state.field(signatureField, false) ? setSignature.of(null) : null,
    ].filter((effect) => effect !== null);

    if (!effects.length) {
        return false;
    }

    view.dispatch({ effects });

    return true;
}

function element(tag: string, className: string, text?: string): HTMLElement {
    const node = document.createElement(tag);

    node.className = className;

    if (text !== undefined) {
        node.textContent = text;
    }

    return node;
}

function menuTooltip(menu: Menu): Tooltip {
    return {
        create: (view) => {
            const list = element('div', 'action-menu');

            list.setAttribute('role', 'menu');
            menu.actions.forEach((action, index) => {
                const item = element('button', 'action-item', action.title);

                item.setAttribute('role', 'menuitem');
                item.setAttribute('aria-selected', String(index === menu.selected));
                item.addEventListener('mousedown', (event) => event.preventDefault());
                item.addEventListener('click', () => choose(view, action));
                list.append(item);
            });

            return {
                dom: list,
                mount: () => list.children[menu.selected]?.scrollIntoView({ block: 'nearest' }),
            };
        },
        pos: menu.pos,
    };
}

function moveMenu(view: EditorView, step: number): boolean {
    const menu = view.state.field(menuField, false);

    if (!menu) {
        return false;
    }

    const count = menu.actions.length;

    view.dispatch({
        effects: setMenu.of({ ...menu, selected: (menu.selected + step + count) % count }),
    });

    return true;
}

function rename(view: EditorView, pos: number, name: string): void {
    const provider = view.state.facet(providerFacet);
    const hooks = view.state.facet(hooksFacet);

    if (!provider || !hooks) {
        return;
    }

    provider
        .rename(view, pos, name)
        .then((edits) => {
            if (edits.length) {
                void hooks.onEdits(edits, `Rename to ${name}`);
            } else {
                hooks.onNotice('Nothing to rename there.');
            }
        })
        .catch((error: unknown) => hooks.onNotice(String(error)));
}

function renameTooltip(target: RenameTarget): Tooltip {
    return {
        above: true,
        create: (view) => {
            const box = element('div', 'rename-box');
            const input = document.createElement('input');
            let done = false;

            const close = (): void => {
                if (done) {
                    return;
                }

                done = true;
                view.dispatch({ effects: setRename.of(null) });
                view.focus();
            };

            input.value = target.name;
            input.spellcheck = false;
            input.setAttribute('aria-label', 'New name');
            input.addEventListener('keydown', (event) => {
                event.stopPropagation();

                if (event.key === 'Escape') {
                    event.preventDefault();
                    close();
                } else if (event.key === 'Enter') {
                    event.preventDefault();

                    const name = input.value.trim();

                    close();

                    if (name && name !== target.name) {
                        rename(view, target.from, name);
                    }
                }
            });
            input.addEventListener('blur', close);
            box.append(input, element('span', 'rename-hint', 'Enter to rename · Esc'));

            return {
                dom: box,
                mount: () => {
                    input.focus();
                    input.select();
                },
            };
        },
        pos: target.from,
    };
}

function signatureCard(info: SignatureInfo): { dom: HTMLElement } {
    const card = element('div', 'signature-card');
    const label = element('code', 'signature-label');
    const active = info.parameters[info.active];
    let last = 0;

    if (active) {
        label.append(
            info.label.slice(0, active[0]),
            element('span', 'signature-active', info.label.slice(active[0], active[1])),
        );
        last = active[1];
    }

    label.append(info.label.slice(last));

    if (info.count > 1) {
        card.append(element('span', 'signature-count', `${info.index + 1}/${info.count}`));
    }

    card.append(label);

    const documentation = info.documentation.split(/\n\s*\n/)[0]?.trim();

    if (documentation) {
        card.append(element('p', 'signature-doc', documentation));
    }

    return { dom: card };
}
