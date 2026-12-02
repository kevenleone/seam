export function fuzzyFilter<T>(
    query: string,
    items: T[],
    key: (item: T) => string,
    limit = 200,
): T[] {
    if (!query.trim()) {
        return items.slice(0, limit);
    }

    return items
        .map((item) => ({ item, score: fuzzyScore(query.trim(), key(item)) }))
        .filter((entry): entry is { item: T; score: number } => entry.score !== null)
        .sort((first, second) => second.score - first.score)
        .slice(0, limit)
        .map((entry) => entry.item);
}

/** A score for `query` as a subsequence of `target` (higher is better), or null when it isn't one. */
export function fuzzyScore(query: string, target: string): null | number {
    if (!query) {
        return 0;
    }

    const needle = query.toLowerCase();
    const haystack = target.toLowerCase();
    const nameStart = haystack.lastIndexOf('/') + 1;
    let score = 0;
    let position = 0;
    let previous = -2;

    for (const character of needle) {
        if (character === ' ') {
            continue;
        }

        const found = haystack.indexOf(character, position);

        if (found === -1) {
            return null;
        }

        score += found === previous + 1 ? 6 : 1;

        if (found === 0 || '/._- '.includes(haystack[found - 1] ?? '')) {
            score += 4;
        }

        if (found >= nameStart) {
            score += 2;
        }

        previous = found;
        position = found + 1;
    }

    return score - target.length * 0.02;
}
