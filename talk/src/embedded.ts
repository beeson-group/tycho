export type Kind = 'scene' | 'data';

export const OPEN = (kind: Kind): string => `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">`;
export const CLOSE = '</script>';
export const NAMED = 'data-tycho-file=';
export const nameOf = (kind: Kind, hash: string): string => `<script type="application/octet-stream" ${NAMED}"${kind}:${hash}">${CLOSE}`;
export const NAMES = /<script type="application\/octet-stream" data-tycho-file="(scene|data):([0-9a-f]{64})"><\/script>/g;
export const FOLDER = '@file';
