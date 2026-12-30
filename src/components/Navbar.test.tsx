import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../hooks/useAuth';
import { ThemeProvider } from '../hooks/useTheme';
import { LandingPage } from '../pages/LandingPage';
import { Navbar } from './Navbar';

function renderAtRoute(pathname: string, children: React.ReactNode): string {
  return renderToStaticMarkup(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[pathname]}>{children}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

test('Navbar omits generic Login button on the landing page (/) and Get Started while preserving theme toggle', () => {
  const html = renderAtRoute('/', <Navbar />);

  assert.doesNotMatch(html, />Login<\/button>/);
  assert.doesNotMatch(html, />Get Started<\/button>/);
  assert.match(html, /aria-label="Switch to (?:dark|light) mode"/);
  assert.match(html, />StudyMate AI<\/span>/);
});

test('Navbar preserves Login button on non-landing routes such as /signup and hides it on /login', () => {
  const signupHtml = renderAtRoute('/signup', <Navbar />);
  assert.match(signupHtml, />Login<\/button>/);
  assert.doesNotMatch(signupHtml, />Get Started<\/button>/);

  const loginHtml = renderAtRoute('/login', <Navbar />);
  assert.doesNotMatch(loginHtml, />Login<\/button>/);
  for (const path of ['/login', '/admin/login', '/admin/login/', '/login?next=quiz']) {
    const html=renderAtRoute(path,<Navbar/>);
    assert.doesNotMatch(html,/Get Started|>Login<\/button>/);
    assert.match(html,/aria-label="Switch to (?:dark|light) mode"/);
    assert.match(html,/>StudyMate AI<\/span>/);
  }
});

test('LandingPage preserves Student Portal, Admin Portal, Feature Grid, and Start Learning CTA', () => {
  const html = renderAtRoute('/', <LandingPage />);

  assert.match(html, /Study Smarter\./);
  assert.match(html, /<span>Student Login<\/span>/);
  assert.match(html, /<span>Student Registration<\/span>/);
  assert.match(html, /<span>Admin Login<\/span>/);
  assert.match(html, /<span>Admin Registration<\/span>/);
  assert.match(html, /Architected for Higher Education Success/);
  assert.match(html, /Start Learning/);
  assert.equal(html.match(/<h3 /g)?.length, 9);
  assert.doesNotMatch(html, /Get Started|institutional authorization|Join Your College Cohort/);
});
