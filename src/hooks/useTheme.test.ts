import assert from 'node:assert/strict';
import test from 'node:test';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  getInitialTheme,
} from './themeStorage.ts';

function withMockGlobals(
  options: {
    storage?: Record<string, string>;
    prefersDark?: boolean;
  },
  run: (ctx: { classes: Set<string>; storageMap: Map<string, string> }) => void,
) {
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevLocalStorage = (globalThis as any).localStorage;

  const storageMap = new Map<string, string>(Object.entries(options.storage || {}));
  const classes = new Set<string>();

  const mockStorage = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageMap.set(key, value);
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
  };

  (globalThis as any).localStorage = mockStorage;
  (globalThis as any).window = {
    matchMedia: () => ({
      matches: Boolean(options.prefersDark),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
  (globalThis as any).document = {
    documentElement: {
      classList: {
        toggle: (cls: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) {
            classes.add(cls);
          } else {
            classes.delete(cls);
          }
        },
        contains: (cls: string) => classes.has(cls),
      },
    },
  };

  try {
    run({ classes, storageMap });
  } finally {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).localStorage = prevLocalStorage;
  }
}

test('getInitialTheme resolves persisted studymate-theme before system preference', () => {
  withMockGlobals({ storage: { [THEME_STORAGE_KEY]: 'dark' }, prefersDark: false }, () => {
    assert.equal(getInitialTheme(), 'dark');
  });

  withMockGlobals({ storage: { [THEME_STORAGE_KEY]: 'light' }, prefersDark: true }, () => {
    assert.equal(getInitialTheme(), 'light');
  });

  withMockGlobals({ storage: { studymate_theme: 'dark' }, prefersDark: false }, () => {
    assert.equal(getInitialTheme(), 'dark');
  });
});

test('getInitialTheme falls back to system prefers-color-scheme when nothing is stored', () => {
  withMockGlobals({ prefersDark: true }, () => {
    assert.equal(getInitialTheme(), 'dark');
  });
  withMockGlobals({ prefersDark: false }, () => {
    assert.equal(getInitialTheme(), 'light');
  });
});

test('applyThemeToDocument toggles .dark class cleanly between light and dark themes', () => {
  withMockGlobals({}, ({ classes }) => {
    applyThemeToDocument('dark');
    assert.equal(classes.has('dark'), true);

    applyThemeToDocument('light');
    assert.equal(classes.has('dark'), false);
  });
});
