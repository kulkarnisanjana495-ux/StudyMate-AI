// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { LandingPage } from './LandingPage';

const auth = vi.hoisted(() => ({ user: null as null | { app_metadata: { account_role: string } } }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Destination() {
  return h('output', null, useLocation().pathname);
}

it.each([
  ['', '/login'],
  ['student', '/dashboard'],
  ['admin', '/live-quiz-arena/admin'],
])('routes Start Learning for role "%s"', (role, path) => {
  auth.user = role ? { app_metadata: { account_role: role } } : null;
  const view = document.createElement('div');
  const root = createRoot(view);
  try {
    act(() => root.render(h(MemoryRouter, null, h(LandingPage), h(Destination))));
    expect(view.querySelectorAll('h3')).toHaveLength(9);
    const button = Array.from(view.querySelectorAll('button')).find(el => el.textContent?.includes('Start Learning'));
    act(() => button!.click());
    expect(view.querySelector('output')?.textContent).toBe(path);
  } finally {
    act(() => root.unmount());
  }
});
