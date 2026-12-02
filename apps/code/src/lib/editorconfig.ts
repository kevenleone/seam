export interface FileStyle {
    finalNewline?: boolean;
    indentSize?: number;
    tabs?: boolean;
    trimTrailingWhitespace?: boolean;
}

interface Section {
    matcher: RegExp;
    properties: Record<string, string>;
}

export function parseEditorconfig(text: string): Section[] {
    const sections: Section[] = [];
    let current: null | Section = null;

    for (const raw of text.split('\n')) {
        const line = raw.trim();

        if (!line || line.startsWith('#') || line.startsWith(';')) {
            continue;
        }

        const header = /^\[(.+)\]$/.exec(line);

        if (header) {
            current = { matcher: globToRegex(header[1]), properties: {} };
            sections.push(current);
            continue;
        }

        const pair = /^([^=:]+)[=:](.*)$/.exec(line);

        if (pair && current) {
            current.properties[pair[1].trim().toLowerCase()] = pair[2].trim().toLowerCase();
        }
    }

    return sections;
}

export function styleFor(sections: Section[], path: string): FileStyle {
    const properties: Record<string, string> = {};

    for (const section of sections) {
        if (section.matcher.test(path)) {
            Object.assign(properties, section.properties);
        }
    }

    const style: FileStyle = {};

    if (properties.indent_style) {
        style.tabs = properties.indent_style === 'tab';
    }

    const size = Number(
        properties.indent_size === 'tab' ? properties.tab_width : properties.indent_size,
    );

    if (size > 0) {
        style.indentSize = size;
    }

    if (properties.trim_trailing_whitespace) {
        style.trimTrailingWhitespace = properties.trim_trailing_whitespace === 'true';
    }

    if (properties.insert_final_newline) {
        style.finalNewline = properties.insert_final_newline === 'true';
    }

    return style;
}

function globToRegex(glob: string): RegExp {
    const anchored = glob.includes('/');
    let pattern = '';

    for (let index = 0; index < glob.length; index++) {
        const character = glob[index];

        if (character === '*' && glob[index + 1] === '*') {
            pattern += '.*';
            index++;
        } else if (character === '*') {
            pattern += '[^/]*';
        } else if (character === '?') {
            pattern += '[^/]';
        } else if (character === '{') {
            const end = glob.indexOf('}', index);

            if (end === -1) {
                pattern += '\\{';
                continue;
            }

            const options = glob.slice(index + 1, end).split(',');

            pattern += `(?:${options.map((option) => option.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('|')})`;
            index = end;
        } else {
            pattern += character.replace(/[.+^$()|[\]\\]/g, '\\$&');
        }
    }

    const prefix = anchored ? '^/?' : '(?:^|/)';

    return new RegExp(`${prefix}${pattern.replace(/^\//, '')}$`);
}
