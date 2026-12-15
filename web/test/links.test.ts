import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contribute, FORM, FORM_LIMIT, LINK_LIMIT, show, OBSERVER } from '../src/links';
import { arrayReference, decodeLink, identifier, read, type TychoObject } from '../src/objects';

interface Cases {
  observer: string;
  link_limit: number;
  form: string;
  form_limit: number;
  show: { name: string; objects: TychoObject[]; observer: string; fits: boolean }[];
  contribute: { name: string; objects: TychoObject[]; link: string; attach: boolean }[];
}

const CASES = JSON.parse(readFileSync(new URL('../../spec/objects/show-contribute.json', import.meta.url), 'utf8')) as Cases;
const HALO = CASES.contribute[0]!.objects;

function browser() {
  const opened: [string, string][] = [];
  const saved: { name: string; href: string }[] = [];
  vi.stubGlobal('window', { open: (url: string, target: string) => (opened.push([url, target]), null) });
  vi.stubGlobal('document', {
    createElement: () => {
      const a = { href: '', download: '', click: () => saved.push({ name: a.download, href: a.href }) };
      return a;
    },
  });
  return { opened, saved };
}

afterEach(() => vi.unstubAllGlobals());

describe('show', () => {
  it('has the constants of the shared cases', () => {
    expect([OBSERVER, LINK_LIMIT, FORM, FORM_LIMIT]).toEqual([CASES.observer, CASES.link_limit, CASES.form, CASES.form_limit]);
  });

  for (const c of CASES.show) {
    it(`puts the objects in the link of the page, or in a file above the limit: ${c.name}`, async () => {
      const { opened, saved } = browser();
      const link = await show(c.objects, { observer: c.observer });
      const page = `${c.observer}o/`;
      if (c.fits) {
        expect(link.startsWith(`${page}#tyo=`)).toBe(true);
        expect(link.length).toBeLessThanOrEqual(LINK_LIMIT);
        expect(await decodeLink(link)).toEqual(c.objects);
        expect(saved).toEqual([]);
      } else {
        expect(link).toBe(page);
        expect(saved.map((s) => s.name)).toEqual([`${identifier(c.objects[0]!)}.tyo`]);
      }
      expect(opened).toEqual([[link, '_blank']]);
    });
  }

  it('opens nothing and saves nothing when the target is null, and takes an address of tycho.observer without its last slash', async () => {
    const { opened, saved } = browser();
    expect(await show(CASES.show[2]!.objects, { target: null })).toBe(`${OBSERVER}o/`);
    expect((await show(HALO, { observer: 'http://localhost:8000', target: '_self' })).startsWith('http://localhost:8000/o/#tyo=')).toBe(true);
    expect(saved).toEqual([]);
    expect(opened.map(([, target]) => target)).toEqual(['_self']);
  });

  it('refuses an empty list and an invalid object', async () => {
    await expect(show([], { target: null })).rejects.toThrow('at least one object');
    await expect(contribute([])).rejects.toThrow('at least one object');
    await expect(contribute([{ kind: 'torus', recipe: {} }])).rejects.toThrow('[object-kind]');
  });
});

describe('contribute', () => {
  for (const c of CASES.contribute) {
    it(`fills the form with the objects up to its limit: ${c.name}`, async () => {
      const made = await contribute(c.objects);
      const stem = identifier(c.objects[0]!);
      expect(made.link).toBe(c.link);
      expect(made.files[0]!.name).toBe(`${stem}.tyo`);
      expect(await read(made.files[0]!)).toEqual(c.objects);
      if (c.attach) {
        expect(made.attach?.name).toBe(`${stem}.json`);
        expect(await made.attach!.text()).toBe(await made.files[0]!.text());
        expect(made.files.map((f) => f.name)).toEqual([`${stem}.tyo`, `${stem}.json`]);
      } else {
        expect(made.attach).toBeNull();
        expect(made.files.length).toBe(1);
      }
    });
  }

  it('refuses objects that refer to arrays, which the runtime does not write', async () => {
    const recipe = {
      model: 'cr3bp/1',
      mass_ratio: 0.5,
      state: arrayReference({ data: new Float64Array(6), shape: [1, 6] }),
      period: arrayReference(Float64Array.of(1)),
    };
    await expect(contribute([{ kind: 'family', recipe }])).rejects.toThrow('pytycho.contribute');
  });

  it('fills the form with transfers, whose orbits are given by value', async () => {
    const orbit = { kind: 'periodic-orbit', recipe: { model: 's2bp/1', mass_ratio: 0.0121, state: [0.5, 0, 0, 0, 1.4, 0], period: 2.2 } };
    const transfer = (departure: typeof orbit) => ({
      kind: 'transfer',
      recipe: { model: 's2bp/1', mass_ratio: 0.0121, departure, arrival: orbit, burns: [{ time: 0, dv: [0, 0.1, 0] }], time_of_flight: 1 },
    });
    const made = await contribute([transfer(orbit), transfer(orbit)]);
    expect(await read(made.files[0]!)).toEqual([transfer(orbit), transfer(orbit)]);
  });
});
