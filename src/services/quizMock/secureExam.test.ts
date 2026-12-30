import assert from 'node:assert/strict';
import test from 'node:test';
import { getOrCreateSecurityIncident, isRestrictedExamShortcut } from './secureExam.ts';

function shortcut(key: string, modifiers: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) {
  return {
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...modifiers,
  };
}

test('blocks common Windows and Mac copy, paste, cut, print, and developer-tools shortcuts', () => {
  for (const key of ['c', 'v', 'x', 'p']) {
    assert.equal(isRestrictedExamShortcut(shortcut(key, { ctrlKey: true })), true);
    assert.equal(isRestrictedExamShortcut(shortcut(key, { metaKey: true })), true);
  }
  assert.equal(isRestrictedExamShortcut(shortcut('F12')), true);
  assert.equal(isRestrictedExamShortcut(shortcut('i', { ctrlKey: true, shiftKey: true })), true);
  assert.equal(isRestrictedExamShortcut(shortcut('j', { ctrlKey: true, shiftKey: true })), true);
  assert.equal(isRestrictedExamShortcut(shortcut('c', { metaKey: true, altKey: true })), true);
});

test('leaves normal answer and accessibility navigation keys available', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Tab', 'Escape', 'a']) {
    assert.equal(isRestrictedExamShortcut(shortcut(key)), false);
  }
});

test('coalesces blur and visibility events into one incident and keeps the tab-switch type', () => {
  const first = getOrCreateSecurityIncident(null, 'fullscreen_exit', 4, () => 'incident-1');
  const coalesced = getOrCreateSecurityIncident(first, 'tab_switch', 4, () => 'incident-2');
  const duplicate = getOrCreateSecurityIncident(coalesced, 'tab_switch', 4, () => 'incident-3');

  assert.equal(coalesced, first);
  assert.equal(duplicate, first);
  assert.equal(first.eventId, 'incident-1');
  assert.equal(first.type, 'tab_switch');
  assert.equal(first.questionNumber, 4);

  first.recorded = true;
  getOrCreateSecurityIncident(first, 'fullscreen_exit', 5, () => 'incident-4');
  assert.equal(first.type, 'tab_switch');
});
