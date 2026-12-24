import type { TypedArray } from '../container.js';
import { fail } from '../errors.js';
import type { ParameterLayer, ParameterPanel } from '../scene.js';
import { inputDef, inputValue, parameterMember, querySets, type PanelScope } from './resolve.js';
import type { SetCache, SetData } from './sets.js';
import type { ParameterAxis, ParameterPanelResult } from './types.js';

export interface PlottedSet {
  set: SetData;
  x: TypedArray;
  y: TypedArray;
  current: number | null;
}

export interface PlottedLayer {
  layer: ParameterLayer;
  sets: PlottedSet[];
}

export interface ForbiddenRegion {
  x: TypedArray;
  lower: TypedArray;
  upper: TypedArray;
}

export interface Plotted {
  x: ParameterAxis;
  y: ParameterAxis;
  forbidden: ForbiddenRegion | null;
  layers: PlottedLayer[];
}

export function parameterAxis(scope: PanelScope, panel: ParameterPanel, key: 'x' | 'y'): ParameterAxis {
  const where = `the ${key} axis of parameter panel ${scope.panel.panel}`;
  let name: unknown = panel[key];
  if (name !== null && typeof name === 'object') {
    const id = (name as { input?: unknown }).input;
    if (typeof id !== 'string' || inputDef(scope.scene, id)?.kind !== 'choice')
      fail('parameter-panel', `${where} names ${JSON.stringify(id)}, which is not a choice`);
    name = inputValue(scope, id);
  }
  if (typeof name !== 'string') fail('parameter-panel', `${where} is ${JSON.stringify(name)}, not the name of a parameter`);
  const range = panel.range?.[key];
  return { parameter: name, log: (panel.log ?? []).includes(name), ...(range === undefined ? {} : { range }) };
}

function forbiddenRegion(pid: string, panel: ParameterPanel, log: boolean, sets: SetCache): ForbiddenRegion | null {
  const spec = panel.forbidden_region;
  if (spec === undefined) return null;
  const curve = (key: 'x' | 'lower' | 'upper'): TypedArray => {
    if (!sets.data.has(spec[key])) fail('parameter-panel', `array ${JSON.stringify(spec[key])} of the forbidden region of panel ${pid} is missing`);
    const array = sets.data.array(spec[key]);
    if (array.shape.length !== 1 || array.shape[0]! < 2)
      fail('parameter-panel', `array ${spec[key]} of the forbidden region of panel ${pid} has shape (${array.shape.join(', ')}), not two or more numbers`);
    return array.data;
  };
  const [x, lower, upper] = [curve('x'), curve('lower'), curve('upper')];
  if (lower.length !== x.length || upper.length !== x.length)
    fail('parameter-panel', `the forbidden region of panel ${pid} has ${x.length} values of x, ${lower.length} of lower, and ${upper.length} of upper`);
  for (let i = 0; i < x.length; i++) {
    if (!Number.isFinite(x[i]!) || (i > 0 && !(x[i]! > x[i - 1]!)) || (log && !(x[i]! > 0)))
      fail('parameter-panel', `the values of x of the forbidden region of panel ${pid} are not finite and increasing${log ? ', from above zero' : ''}`);
    if (lower[i]! > upper[i]!) fail('parameter-panel', `the lower curve of the forbidden region of panel ${pid} is above the upper one at x = ${x[i]}`);
  }
  return { x, lower, upper };
}

export function layerInput(scope: Pick<PanelScope, 'scene'>, pid: string, layer: ParameterLayer): string | undefined {
  if (layer.input === undefined) return undefined;
  const def = inputDef(scope.scene, layer.input);
  if (def === undefined || def.kind !== 'parameter' || (def.scope ?? 'shared') !== 'shared')
    fail('parameter-panel', `a layer of parameter panel ${pid} names ${JSON.stringify(layer.input)}, which is not a shared input of kind parameter`);
  return layer.input;
}

export function plotted(scope: PanelScope, panel: ParameterPanel, sets: SetCache): Plotted {
  const pid = scope.panel.panel;
  if (panel.x === undefined || panel.y === undefined || !Array.isArray(panel.layers)) fail('parameter-panel', `parameter panel ${pid} lacks x, y, or layers`);
  if (panel.log !== undefined && !Array.isArray(panel.log))
    fail('parameter-panel', `the log of parameter panel ${pid} is ${JSON.stringify(panel.log)}, not a list of parameters`);
  const x = parameterAxis(scope, panel, 'x');
  const y = parameterAxis(scope, panel, 'y');
  const column = (set: SetData, axis: ParameterAxis, key: string): TypedArray => {
    if (!set.hasParameter(axis.parameter))
      fail('parameter-panel', `trajectory set ${set.id} lacks parameter ${JSON.stringify(axis.parameter)} for the ${key} axis of panel ${pid}`);
    const values = set.parameter(axis.parameter);
    if (axis.log) {
      for (let i = 0; i < values.length; i++) {
        if (!(values[i]! > 0)) {
          fail(
            'parameter-panel',
            `parameter ${JSON.stringify(axis.parameter)} of trajectory set ${set.id} is not positive on every member, and the ${key} axis of panel ${pid} is logarithmic`,
          );
        }
      }
    }
    return values;
  };
  const layers = panel.layers.map((layer): PlottedLayer => {
    if (layer === null || typeof layer !== 'object' || layer.sets === undefined) fail('parameter-panel', `a layer of parameter panel ${pid} lacks sets`);
    const input = layerInput(scope, pid, layer);
    const parameter = input === undefined ? undefined : (inputDef(scope.scene, input) as { parameter: string }).parameter;
    return {
      layer,
      sets: querySets(scope, layer.sets).map((id): PlottedSet => {
        const set = sets.get(id);
        const out: PlottedSet = { set, x: column(set, x, 'x'), y: column(set, y, 'y'), current: null };
        if (input !== undefined) {
          if (!set.hasParameter(parameter!))
            fail('parameter-panel', `trajectory set ${id} lacks parameter ${JSON.stringify(parameter)} for input ${input} of panel ${pid}`);
          out.current = parameterMember(scope, { input }, set);
        }
        return out;
      }),
    };
  });
  return { x, y, forbidden: forbiddenRegion(pid, panel, x.log, sets), layers };
}

export function parameterPanel(scope: PanelScope, panel: ParameterPanel, sets: SetCache): ParameterPanelResult {
  const p = plotted(scope, panel, sets);
  return {
    kind: 'parameters',
    x: p.x,
    y: p.y,
    ...(p.forbidden === null
      ? {}
      : { forbidden_region: { x: Array.from(p.forbidden.x), lower: Array.from(p.forbidden.lower), upper: Array.from(p.forbidden.upper) } }),
    layers: p.layers.map((l) => ({ sets: l.sets.map((s) => ({ set: s.set.id, x: Array.from(s.x), y: Array.from(s.y), current: s.current })) })),
  };
}
