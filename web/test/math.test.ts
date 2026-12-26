import { describe, expect, it } from 'vitest';
import { labelRuns, plainLabel } from '../src/runtime/math';

describe('labels with symbols between dollar signs', () => {
  it('are split into words and symbols, letters in italic and digits upright', () => {
    expect(labelRuns('Jacobi constant $C$')).toEqual([{ text: 'Jacobi constant ' }, { text: 'C', math: 'italic' }]);
    expect(labelRuns('$\\dot{x}_0$ [VU]')).toEqual([{ text: 'ẋ', math: 'italic' }, { text: '₀', math: 'roman', shift: 'sub' }, { text: ' [VU]' }]);
    expect(labelRuns('$v_x$')).toEqual([
      { text: 'v', math: 'italic' },
      { text: 'x', math: 'italic', shift: 'sub' },
    ]);
    expect(labelRuns('$\\Phi^{-1}$')).toEqual([
      { text: 'Φ', math: 'roman' },
      { text: '⁻¹', math: 'roman', shift: 'sup' },
    ]);
  });

  it('contain a fraction with its two parts, of which one half has a character of its own', () => {
    const half = { text: '½', math: 'roman', over: [[{ text: '1', math: 'roman' }], [{ text: '2', math: 'roman' }]] };
    expect(labelRuns('$\\frac{1}{2}T$')).toEqual([half, { text: 'T', math: 'italic' }]);
    expect(labelRuns('$½T$')).toEqual(labelRuns('$\\frac12T$'));
    expect(labelRuns('$2\\frac{1}{2}$')).toEqual([{ text: '2', math: 'roman' }, half]);
  });

  it.each([
    ['$x_0$, $\\dot x_0$, $\\mu$, $\\tau$', 'x₀, ẋ₀, μ, τ'],
    ['$\\lambda_\\max$', 'λₘₐₓ'],
    ['$\\ln\\sigma_\\max(\\Phi(t+\\Delta t, t))/\\Delta t$', 'ln σₘₐₓ(Φ(t+Δt, t))/Δt'],
    ['$\\log_{10}$ stability index', 'log₁₀ stability index'],
    ['$\\ln|\\lambda|/T$ and $½|\\lambda+1/\\lambda|$', 'ln|λ|/T and ½|λ+1/λ|'],
    ['$\\frac{1}{2}(x + 1)$', '½(x + 1)'],
    ['$\\frac{2\\pi}{T}$, $\\frac ab$', '2π/T, a/b'],
    ['$\\frac{a+b}{c-1}$', '(a+b)/(c−1)'],
    ['$\\nu = \\mu - x$', 'ν = μ − x'],
    ['$\\mathcal{L}_1$ and $m_2$', 'ℒ₁ and m₂'],
    ['$2T$ and $-x$', '2T and −x'],
    ['$\\mathrm{ab} x$', 'ab x'],
  ])('are written as %s in plain text %s', (label, plain) => {
    expect(plainLabel(label)).toBe(plain);
  });

  it.each([
    '',
    'radius',
    '$',
    'costs 5$',
    'costs $5 to $10',
    '$ x $',
    'a $$ b',
    '$\\mathcal{M}$',
    '$\\frac{1}$',
    '$\\frac{1}{x_0}$',
    '$\\frac{}{2}$',
    '$x_$',
    '$x^{2$',
    '$\\dot{\\mu}$',
    '$é$',
  ])('are left as typed when they are not such a label: %s', (label) => {
    expect(labelRuns(label)).toEqual(label === '' ? [] : [{ text: label }]);
    expect(plainLabel(label)).toBe(label);
  });

  it.each([
    ['costs \\$5 or \\$6', 'costs $5 or $6'],
    ['$x$ for \\$5', 'x for $5'],
    ['\\$x$ and $y$', '$x$ and y'],
    ['\\$', '$'],
  ])('contain a dollar sign when it is written as in %s', (label, plain) => {
    expect(plainLabel(label)).toBe(plain);
  });

  it('are split into the same runs without a second reading', () => {
    expect(labelRuns('Speed, $\\dot{x}_0$')).toBe(labelRuns('Speed, $\\dot{x}_0$'));
  });

  it('keep an unknown command as its source beside a symbol', () => {
    expect(plainLabel('$x$ and $\\foo$')).toBe('x and $\\foo$');
  });
});
