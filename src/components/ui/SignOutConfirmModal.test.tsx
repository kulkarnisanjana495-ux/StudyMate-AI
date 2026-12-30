import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../../hooks/useAuth';
import { ProtectedRoute } from '../ProtectedRoute';
import { SignOutConfirmModal } from './SignOutConfirmModal';

test('SignOutConfirmModal returns empty markup when closed', () => {
  const html = renderToStaticMarkup(
    <SignOutConfirmModal isOpen={false} onClose={() => {}} onConfirm={() => {}} />
  );
  assert.equal(html, '');
});

test('SignOutConfirmModal renders required copy, icons, dark/light tokens, responsive actions, and animations when open', () => {
  const html = renderToStaticMarkup(
    <SignOutConfirmModal isOpen={true} onClose={() => {}} onConfirm={() => {}} />
  );

  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /<h3[^>]*>Sign Out<\/h3>/);
  assert.match(html, /Are you sure you want to sign out of your account\?/);
  assert.match(html, /<span>Cancel<\/span>/);
  assert.match(html, /<span>Yes, Sign Out<\/span>/);
  assert.match(html, /lucide-log-out/);

  // Light and dark mode styling
  assert.match(html, /bg-white dark:bg-slate-900/);
  assert.match(html, /border-slate-200 dark:border-slate-800/);
  assert.match(html, /text-slate-900 dark:text-white/);
  assert.match(html, /text-slate-600 dark:text-slate-300/);

  // Subtle opening/closing transitions + responsive buttons + backdrop
  assert.match(html, /data-testid="sign-out-modal-backdrop"/);
  assert.match(html, /transition-opacity duration-200/);
  assert.match(html, /transition-all duration-200/);
  assert.match(html, /flex-col-reverse gap-2\.5 sm:flex-row sm:justify-end/);
  assert.match(html, /w-full sm:w-auto/);
});

test('SignOutConfirmModal disables controls and shows loading spinner while sign-out is processing', () => {
  const html = renderToStaticMarkup(
    <SignOutConfirmModal
      isOpen={true}
      isSigningOut={true}
      onClose={() => {}}
      onConfirm={() => {}}
    />
  );

  // Close (X), Cancel, and Yes, Sign Out must all be disabled while busy
  const disabledMatches = html.match(/disabled=""/g) ?? [];
  assert.equal(disabledMatches.length, 3);
  assert.match(html, /animate-spin/);
});

test('ProtectedRoute blocks access to Student and Admin dashboards when unauthenticated (e.g. after sign-out)', () => {
  const studentHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute portal="student">
                <div>Student Secret Dashboard</div>
              </ProtectedRoute>
            }
          />
          <Route path="/login" element={<div>Student Login Page</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );

  assert.doesNotMatch(studentHtml, /Student Secret Dashboard/);

  const adminHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/live-quiz-arena/admin']}>
        <Routes>
          <Route
            path="/live-quiz-arena/admin"
            element={
              <ProtectedRoute portal="admin">
                <div>Admin Secret Dashboard</div>
              </ProtectedRoute>
            }
          />
          <Route path="/admin/login" element={<div>Admin Login Page</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );

  assert.doesNotMatch(adminHtml, /Admin Secret Dashboard/);
});
