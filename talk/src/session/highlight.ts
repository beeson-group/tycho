const HIGHLIGHT_TAGS = (
  'section h1 h2 h3 h4 h5 h6 p li td th dt dd figcaption caption blockquote pre code span a ' +
  'strong em b i u s sub sup small cite mark abbr q kbd samp var dfn time data bdi bdo del ins aside div label summary'
).split(' ');

export const highlightSelector = (name: string, prefix = ''): string => HIGHLIGHT_TAGS.map((t) => `${prefix}${t}::highlight(${name})`).join(', ');
