import { describe, it, expect } from 'vitest';
import {
  tier1Range,
  planTiers,
  latestInRange,
  isValidSpec,
  VALID_RANGE,
  classify,
  greenPhases,
  isFullyGreen,
  hasRegression,
} from './tiers.ts';

const ok = { exitCode: 0 };
const bad = { exitCode: 1 };

describe('tier1Range', () => {
  it.each([
    ['3.0.0', '^3.x'],
    ['1.2.3', '^1.x'],
    ['^2.4.1', '^2.x'],
    ['~15.0.0', '^15.x'],
    ['v4.1.0', '^4.x'],
    ['0.8.1', '~0.8.x'],
    ['0.0.8', '~0.0.x'],
    ['^0.12.0', '~0.12.x'],
    ['1.2', '^1.x'],
  ])('%s -> %s', (pinned, expected) => {
    expect(tier1Range(pinned)).toBe(expected);
  });

  it.each(['', 'latest', '*', 'git+https://x/y.git', 'file:../x', 'workspace:*', '1', 'x.y.z'])(
    'returns undefined for unparsable %j',
    (pinned) => {
      expect(tier1Range(pinned)).toBeUndefined();
    },
  );
});

describe('planTiers', () => {
  it('lodash 3 -> 4: tier 1 range then tier 2 exact latest', () => {
    expect(planTiers('3.10.1', '4.17.21')).toEqual([
      { tier: 1, spec: '^3.x', kind: 'range' },
      { tier: 2, spec: '4.17.21', kind: 'exact' },
    ]);
  });

  it('omits tier 2 when latest lies inside the tier-1 range', () => {
    expect(planTiers('4.0.0', '4.17.21')).toEqual([{ tier: 1, spec: '^4.x', kind: 'range' }]);
  });

  it('major 0 uses ~0.minor.x and tier 2 when latest leaves that minor', () => {
    expect(planTiers('0.8.1', '0.9.0')).toEqual([
      { tier: 1, spec: '~0.8.x', kind: 'range' },
      { tier: 2, spec: '0.9.0', kind: 'exact' },
    ]);
    expect(planTiers('0.8.1', '0.8.9')).toEqual([{ tier: 1, spec: '~0.8.x', kind: 'range' }]);
  });

  it('omits tier 2 when latest is unknown or not strict semver', () => {
    expect(planTiers('1.0.0', 'unknown')).toEqual([{ tier: 1, spec: '^1.x', kind: 'range' }]);
    expect(planTiers('1.0.0', '2.0.0 && rm -rf /').map((t) => t.tier)).toEqual([1]);
  });

  it('omits tier 1 when pinned is unparsable', () => {
    expect(planTiers('latest', '2.0.0')).toEqual([{ tier: 2, spec: '2.0.0', kind: 'exact' }]);
  });

  it('is empty when nothing can be tried', () => {
    expect(planTiers('latest', 'unknown')).toEqual([]);
  });
});

describe('latestInRange', () => {
  it('matches the major for caret ranges', () => {
    expect(latestInRange('^4.x', '4.17.21')).toBe(true);
    expect(latestInRange('^4.x', '5.0.0')).toBe(false);
  });
  it('matches 0.minor for tilde ranges', () => {
    expect(latestInRange('~0.8.x', '0.8.5')).toBe(true);
    expect(latestInRange('~0.8.x', '0.9.0')).toBe(false);
    expect(latestInRange('~0.8.x', '1.0.0')).toBe(false);
  });
});

describe('isValidSpec / VALID_RANGE', () => {
  it.each(['^1.x', '^15.x', '~0.0.x', '~0.12.x', '1.2.3', '2.0.0-beta.1'])('accepts %s', (s) => {
    expect(isValidSpec(s)).toBe(true);
  });

  it.each([
    '^0.x', '^1', '^1.2.3', '~1.x', '~0.8', '>=1', '*', 'latest', '^1.x ', ' ^1.x', '^1.x;ls',
    '^1.x || ^2.x', '^01.x', '^-1.x', '', '--save', '^1.x\n', '^1234567890.x',
  ])('rejects %j', (s) => {
    expect(VALID_RANGE.test(s)).toBe(false);
    expect(isValidSpec(s)).toBe(false);
  });
});

describe('phase comparison', () => {
  it('counts green phases; missing test counts as not green', () => {
    expect(greenPhases({ install: ok, build: bad })).toBe(1);
    expect(greenPhases({ install: ok, build: ok, test: ok })).toBe(3);
  });

  it('fully green ignores a missing test phase', () => {
    expect(isFullyGreen({ install: ok, build: ok })).toBe(true);
    expect(isFullyGreen({ install: ok, build: ok, test: bad })).toBe(false);
  });

  it('classifies fully green as improved', () => {
    expect(classify({ install: bad, build: bad }, { install: ok, build: ok, test: ok })).toBe('improved');
  });

  it('classifies a higher green count as improved', () => {
    expect(classify({ install: bad, build: bad }, { install: ok, build: bad })).toBe('improved');
  });

  it('classifies equal counts as no-change', () => {
    expect(classify({ install: ok, build: bad }, { install: ok, build: bad })).toBe('no-change');
  });

  it('classifies green -> red as regressed even when the count rises', () => {
    const before = { install: ok, build: bad, test: bad };
    const after = { install: bad, build: ok, test: ok };
    expect(hasRegression(before, after)).toBe(true);
    expect(classify(before, after)).toBe('regressed');
  });

  it('a lower green count is regressed', () => {
    expect(classify({ install: ok, build: ok, test: bad }, { install: ok, build: bad, test: bad })).toBe('regressed');
  });
});
