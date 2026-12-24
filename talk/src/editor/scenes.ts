import { NAMED } from '../embedded.ts';

type Scenes = { full(text: string): string; short(text: string): string; fetched(text: string): Promise<string> };
const scenes = (): Scenes | undefined => (window as unknown as { Beeson?: { scenes?: Scenes } }).Beeson?.scenes;

export const LOADING = 'A scene of the copy was still loading when it was copied. Copy it again to paste it into another talk.';
export const unloaded = (text: string): boolean => text.includes(NAMED);
export const fullText = (text: string): string => scenes()?.full(text) ?? text;
export const shortText = (text: string): string => scenes()?.short(text) ?? text;
export const fetchedText = async (text: string): Promise<string> => (unloaded(text) ? ((await scenes()?.fetched(text)) ?? text) : text);
