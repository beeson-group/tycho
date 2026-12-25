const IGNORED_BY_PASSWORD_MANAGERS: readonly (readonly [string, string])[] = [
  ['autocomplete', 'off'],
  ['data-np-skip', ''],
  ['data-1p-ignore', ''],
  ['data-lpignore', 'true'],
  ['data-bwignore', ''],
  ['data-form-type', 'other'],
  ['data-protonpass-ignore', 'true'],
];

export function ignoreAutofill<T extends HTMLInputElement | HTMLTextAreaElement>(field: T): T {
  for (const [name, value] of IGNORED_BY_PASSWORD_MANAGERS) field.setAttribute(name, value);
  if (field.type !== 'date' && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) field.style.fontSize = '16px';
  return field;
}
