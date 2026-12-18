import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  DEPARTMENT_CATALOG,
  filterDepartments,
  findDepartmentCatalogMatch,
} from '../constants/departments';
import { AuthProvider } from '../hooks/useAuth';
import { AdminProfileMenu } from './liveQuizArena/AdminProfileMenu';
import { DepartmentSelector } from './DepartmentSelector';
import { AdminSignupPage } from '../pages/AdminSignupPage';
import { SignupPage } from '../pages/SignupPage';
import { CompleteProfilePage } from '../pages/CompleteProfilePage';
import {
  cleanDepartmentLabel,
  isDepartmentMatch,
  uniqueDepartments,
} from '../../supabase/functions/_shared/liveQuizArenaContract';

test('DEPARTMENT_CATALOG includes all 30 required departments with full names', () => {
  assert.equal(DEPARTMENT_CATALOG.length, 30);
  const names = DEPARTMENT_CATALOG.map((d) => d.name);

  assert.ok(names.includes('Computer Science and Engineering (CSE)'));
  assert.ok(names.includes('Information Science and Engineering (ISE)'));
  assert.ok(names.includes('Artificial Intelligence and Machine Learning (AI & ML)'));
  assert.ok(names.includes('Artificial Intelligence and Data Science (AI & DS)'));
  assert.ok(names.includes('Computer Science and Business Systems (CSBS)'));
  assert.ok(names.includes('Computer Science and Design (CSD)'));
  assert.ok(names.includes('Computer Science and Engineering (Cyber Security)'));
  assert.ok(names.includes('Computer Science and Engineering (Internet of Things)'));
  assert.ok(names.includes('Electronics and Communication Engineering (ECE)'));
  assert.ok(names.includes('Electrical and Electronics Engineering (EEE)'));
  assert.ok(names.includes('Mechanical Engineering (ME)'));
  assert.ok(names.includes('Civil Engineering (CE)'));
  assert.ok(names.includes('Biotechnology (BT)'));
  assert.ok(names.includes('Chemical Engineering'));
  assert.ok(names.includes('Biomedical Engineering'));
  assert.ok(names.includes('Automobile Engineering'));
  assert.ok(names.includes('Aeronautical Engineering'));
  assert.ok(names.includes('Aerospace Engineering'));
  assert.ok(names.includes('Robotics and Automation'));
  assert.ok(names.includes('Mechatronics Engineering'));
  assert.ok(names.includes('Industrial Engineering'));
  assert.ok(names.includes('Instrumentation and Control Engineering'));
  assert.ok(names.includes('Environmental Engineering'));
  assert.ok(names.includes('Mining Engineering'));
  assert.ok(names.includes('Petroleum Engineering'));
  assert.ok(names.includes('Agricultural Engineering'));
  assert.ok(names.includes('Textile Engineering'));
  assert.ok(names.includes('Food Technology'));
  assert.ok(names.includes('Electronics Engineering'));
  assert.ok(names.includes('Metallurgical Engineering'));
});

test('filterDepartments searches comp and elec keywords and returns full department names', () => {
  const compMatches = filterDepartments('comp').map((d) => d.name);
  assert.ok(compMatches.includes('Computer Science and Engineering (CSE)'));
  assert.ok(compMatches.includes('Computer Science and Business Systems (CSBS)'));
  assert.ok(compMatches.includes('Computer Science and Design (CSD)'));
  assert.ok(compMatches.includes('Computer Science and Engineering (Cyber Security)'));
  assert.ok(compMatches.includes('Computer Science and Engineering (Internet of Things)'));

  const elecMatches = filterDepartments('elec').map((d) => d.name);
  assert.ok(elecMatches.includes('Electronics and Communication Engineering (ECE)'));
  assert.ok(elecMatches.includes('Electrical and Electronics Engineering (EEE)'));
  assert.ok(elecMatches.includes('Electronics Engineering'));

  assert.equal(
    findDepartmentCatalogMatch('Computer Science and Engineering (Cyber Security)')?.id,
    'cse-cs'
  );
  assert.equal(findDepartmentCatalogMatch('Marine Engineering'), null);
});

test('AdminProfileMenu renders profile icon without permanent name and displays Full Name, Email, and College Name in order without Administrator', () => {
  const closedHtml = renderToStaticMarkup(
    <AdminProfileMenu
      fullName="Rashmi Madhvacharya Chimmalagi"
      email="rashmi@college.edu"
      collegeLabel="Basaveshwar Engineering College"
      initialOpen={false}
    />
  );

  assert.match(closedHtml, /aria-label="Profile"/);
  assert.doesNotMatch(closedHtml, /Rashmi/);
  assert.doesNotMatch(closedHtml, /rashmi@college\.edu/);
  assert.doesNotMatch(closedHtml, /Basaveshwar Engineering College/);

  const openHtml = renderToStaticMarkup(
    <AdminProfileMenu
      fullName="Rashmi Madhvacharya Chimmalagi"
      email="rashmi@college.edu"
      collegeLabel="Basaveshwar Engineering College"
      initialOpen={true}
    />
  );

  assert.doesNotMatch(openHtml, /Administrator/i);
  assert.match(openHtml, />Full Name<\/dt>/);
  assert.match(openHtml, />Rashmi Madhvacharya Chimmalagi<\/dd>/);
  assert.match(openHtml, />Email<\/dt>/);
  assert.match(openHtml, />rashmi@college\.edu<\/dd>/);
  assert.match(openHtml, />College Name<\/dt>/);
  assert.match(openHtml, />Basaveshwar Engineering College<\/dd>/);

  const fullNamePos = openHtml.indexOf('>Full Name</dt>');
  const emailPos = openHtml.indexOf('>Email</dt>');
  const collegePos = openHtml.indexOf('>College Name</dt>');
  assert.ok(fullNamePos !== -1 && emailPos !== -1 && collegePos !== -1);
  assert.ok(fullNamePos < emailPos && emailPos < collegePos);
  assert.match(openHtml, /dark:bg-slate-900/);
});

test('Admin Dashboard keeps only a single Create Quiz entry across layout and dashboard page', () => {
  const layoutSource = fs.readFileSync(
    path.resolve(process.cwd(), 'StudyMate-AI-question-papers-git/src/pages/LiveQuizArenaAdminLayout.tsx'),
    'utf8'
  );
  const dashboardSource = fs.readFileSync(
    path.resolve(process.cwd(), 'StudyMate-AI-question-papers-git/src/pages/LiveQuizArenaDashboardPage.tsx'),
    'utf8'
  );

  const layoutMatches = layoutSource.match(/\/live-quiz-arena\/admin\/quizzes\/new/g) ?? [];
  const dashboardMatches = dashboardSource.match(/\/live-quiz-arena\/admin\/quizzes\/new/g) ?? [];

  assert.equal(layoutMatches.length, 1);
  assert.equal(dashboardMatches.length, 0);
});

test('DepartmentSelector shows Search placeholder and custom department input when custom selected', () => {
  const emptyHtml = renderToStaticMarkup(
    <DepartmentSelector value="" onChange={() => {}} required />
  );
  assert.match(emptyHtml, /Search or select your department/);
  assert.doesNotMatch(emptyHtml, /Enter your department name/);

  const customHtml = renderToStaticMarkup(
    <DepartmentSelector
      value="Marine Engineering"
      isCustomSelected={true}
      onChange={() => {}}
      required
    />
  );
  assert.match(customHtml, /Other \/ Custom Department/);
  assert.match(customHtml, /placeholder="Enter your department name"/);
  assert.match(customHtml, /value="Marine Engineering"/);
});

test('AdminSignupPage, SignupPage, and CompleteProfilePage enforce Email labels, clear placeholders, and zero phone inputs', () => {
  const adminHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/admin/signup']}>
        <AdminSignupPage />
      </MemoryRouter>
    </AuthProvider>
  );

  assert.doesNotMatch(adminHtml, />Gmail\s*</);
  assert.doesNotMatch(adminHtml, /Enter your Gmail/);
  assert.doesNotMatch(adminHtml, /type="tel"|Phone Number/i);
  assert.match(adminHtml, /Email <span/);
  assert.match(adminHtml, /placeholder="Enter your full name"/);
  assert.match(adminHtml, /placeholder="Enter your Admin ID"/);
  assert.match(adminHtml, /placeholder="Search or select your college"/);
  assert.match(adminHtml, /Search or select your department/);
  assert.match(adminHtml, /placeholder="Enter your email address"/);
  assert.match(adminHtml, /placeholder="Enter your password"/);
  assert.match(adminHtml, /placeholder="Re-enter your password"/);

  const studentHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/signup']}>
        <SignupPage />
      </MemoryRouter>
    </AuthProvider>
  );

  assert.doesNotMatch(studentHtml, /Gmail|type="tel"|Phone Number/i);
  assert.match(studentHtml, /placeholder="Enter your full name"/);
  assert.match(studentHtml, /placeholder="Enter your email address"/);
  assert.match(studentHtml, /placeholder="Enter your password"/);
  assert.match(studentHtml, /placeholder="Re-enter your password"/);

  const completeProfileHtml = renderToStaticMarkup(
    <AuthProvider>
      <MemoryRouter initialEntries={['/complete-profile']}>
        <CompleteProfilePage />
      </MemoryRouter>
    </AuthProvider>
  );

  assert.doesNotMatch(completeProfileHtml, /Gmail|type="tel"|Phone Number/i);
  assert.match(completeProfileHtml, /Search or select your college/);
  assert.match(completeProfileHtml, /Search or select your department/);
  assert.match(completeProfileHtml, /placeholder="Enter your USN"/);
  assert.match(completeProfileHtml, /Select your division/);
  assert.match(completeProfileHtml, /Select your year/);
  assert.match(completeProfileHtml, /Select your semester|Select your year first/);
});

test('Contract department helpers preserve specializations and custom departments for audience filters', () => {
  assert.equal(
    cleanDepartmentLabel('Computer Science and Engineering (Cyber Security)'),
    'Computer Science and Engineering (Cyber Security)'
  );
  assert.equal(
    cleanDepartmentLabel('Computer Science and Engineering (Internet of Things)'),
    'Computer Science and Engineering (Internet of Things)'
  );
  assert.equal(cleanDepartmentLabel('Industrial Engineering'), 'Industrial Engineering');
  assert.equal(cleanDepartmentLabel('Marine Engineering'), 'Marine Engineering');

  assert.equal(
    isDepartmentMatch(
      'Computer Science and Engineering (Cyber Security)',
      'Computer Science and Engineering (CSE)'
    ),
    false
  );
  assert.equal(
    isDepartmentMatch('Industrial Engineering', 'Industrial Engineering and Management (IEM)'),
    false
  );
  assert.equal(
    isDepartmentMatch('Artificial Intelligence and Machine Learning (AI & ML)', 'AIML'),
    true
  );

  const audienceDepts = uniqueDepartments([
    'Computer Science and Engineering (Cyber Security)',
    'Industrial Engineering',
    'Marine Engineering',
  ]);
  assert.ok(audienceDepts.includes('Computer Science and Engineering (Cyber Security)'));
  assert.ok(audienceDepts.includes('Industrial Engineering'));
  assert.ok(audienceDepts.includes('Marine Engineering'));
});
