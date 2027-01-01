export type Slide = { has: (name: string) => boolean; lettered: boolean; heading: () => string };
export type Head = { text: string; letter?: string };

export const OUTLINE = 'outline';

const APPENDIX = 'Appendix slides';

const letterOf = (k: number): string => (k < 26 ? '' : letterOf(Math.floor(k / 26) - 1)) + String.fromCharCode(65 + (k % 26));

export const headOf = (letter: string | undefined, name: string): string => (letter ? `Appendix ${letter}: ${name}` : name);

export function runningHeads(slides: Slide[]): Head[] {
  let text = '';
  let letters = 0;
  let appendix = false;
  return slides.map(({ has, lettered, heading }) => {
    const section = has('section');
    const letter = appendix && section && lettered ? letterOf(letters++) : undefined;
    if (section) text = headOf(letter, heading());
    if (has('closing')) {
      text = APPENDIX;
      appendix = true;
    }
    return { text, letter };
  });
}
