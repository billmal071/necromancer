import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Dockerfile', () => {
  const df = readFileSync('Dockerfile', 'utf-8');
  it('copies the pre-generated reports into the runtime image (the viewer reads ./site/reports)', () => {
    const runtime = df.slice(df.lastIndexOf('FROM '));
    expect(runtime).toMatch(/^COPY site \.\/site$/m);
  });
  it('still runs as a non-root user', () => {
    expect(df).toMatch(/^USER necromancer$/m);
  });
});
