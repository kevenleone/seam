import { Facet } from '@codemirror/state';

/** The folder-relative path of the file a state holds. */
export const pathFacet = Facet.define<string, string>({ combine: (values) => values[0] ?? '' });
