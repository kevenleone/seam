import type { ReactElement } from 'react';

import { Icon as SeamIcon, type IconName as SeamIconName } from '../../../../src/components/Icon';

const OWN = {
    changes:
        'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    circle: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
    file: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5',
    files: 'M15 3H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7zM15 3v4h4M4 7v12a2 2 0 0 0 2 2h9',
    newFile: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 11v6M9 14h6',
    newFolder:
        'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6M9 13h6',
    replace: 'M4 7h11M11 3l4 4-4 4M20 17H9M13 13l-4 4 4 4',
    terminal: 'M4 5h16v14H4zM8 9l3 3-3 3M13 15h4',
} as const;

export type IconName = keyof typeof OWN | SeamIconName;

export function CodeMark({ size }: { size: number }): ReactElement {
    return (
        <svg aria-hidden="true" height={size} viewBox="0 0 100 100" width={size}>
            <rect
                fill="var(--control)"
                height="100"
                rx="22"
                stroke="var(--control-line)"
                width="100"
            />
            <path
                d="M37 31L22 50l15 19"
                fill="none"
                stroke="var(--add)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="7"
            />
            <path
                d="M63 31l15 19-15 19"
                fill="none"
                stroke="var(--del)"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="7"
            />
            <path d="M55 27L45 73" stroke="var(--accent)" strokeLinecap="round" strokeWidth="6" />
        </svg>
    );
}

export function Icon({
    className,
    name,
    size = 14,
}: {
    className?: string;
    name: IconName;
    size?: number;
}): ReactElement {
    if (!(name in OWN)) {
        return <SeamIcon className={className} name={name as SeamIconName} size={size} />;
    }

    return (
        <svg
            aria-hidden="true"
            className={className}
            fill="none"
            height={size}
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            viewBox="0 0 24 24"
            width={size}
        >
            <path d={OWN[name as keyof typeof OWN]} />
        </svg>
    );
}
