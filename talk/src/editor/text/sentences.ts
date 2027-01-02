export function sentences(list: (string | null | undefined)[]): string {
  const said = [...new Set(list.filter((p) => !!p))] as string[];
  return said.map((p, i) => (i < said.length - 1 ? p.replace(/\.$/, '') : p)).join('. ');
}
