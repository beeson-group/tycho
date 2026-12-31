import type { Person } from './api.ts';

export type Suggestion = { person: Person; name: number[]; login: number[] };

const fold = (text: string) => Array.from(text, (letter) => letter.normalize('NFD')[0]!.toLowerCase());

const spread = (at: number[]) => (at.length ? at[at.length - 1]! - at[0]! : Infinity);

function lettersOf(typed: string[], text: string): number[] {
  const letters = fold(text);
  let best: number[] = [];
  letters.forEach((_, start) => {
    const at: number[] = [];
    for (let i = start; i < letters.length && at.length < typed.length; i++) if (letters[i] === typed[at.length]) at.push(i);
    if (at.length === typed.length && spread(at) < spread(best)) best = at;
  });
  return best;
}

export function suggest(text: string, people: Person[]): Suggestion[] {
  const typed = fold(text.replace(/^@/, ''));
  return people
    .map((person) => {
      const [name, login] = [lettersOf(typed, person.name), lettersOf(typed, person.login)];
      const byLogin = spread(login) < spread(name);
      return {
        person,
        name: byLogin ? [] : name,
        login: byLogin ? login : [],
        at: byLogin ? login : name,
        exact: fold(person.login).join('') === typed.join(''),
      };
    })
    .filter(({ at }) => at.length > 0)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || spread(a.at) - spread(b.at) || a.at[0]! - b.at[0]!)
    .map(({ person, name, login }) => ({ person, name, login }));
}
