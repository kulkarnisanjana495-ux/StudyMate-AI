import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  copyTutorAnswerToClipboard,
  formatTutorAnswerForClipboard,
  stripTutorCitationsFromMarkdown,
} from './answerClipboard';
import { TutorCopyMenu } from '../../components/aiTutor/TutorCopyMenu';
import { TutorShareModal } from '../../components/aiTutor/TutorShareModal';
import {
  buildAiTutorShareUrl,
  isLocalOriginUrl,
  normalizePublicOriginUrl,
  resolveShareBaseUrl,
} from './shareUrl';
import { resolveTutorEditMarks } from './aiTutorService';

test('formatTutorAnswerForClipboard preserves headings, lists, equations, tables, code, and PDF citations in both Markdown and HTML', () => {
  const shortAnswer = formatTutorAnswerForClipboard('Isokinetic velocity equals stack gas velocity (p45).', [45]);
  assert.match(shortAnswer.plainText, /Source pages: 45/);
  assert.match(shortAnswer.html, /<strong>Source pages:<\/strong> 45/);

  const detailedMarkdown = [
    '## Stack Sampling Overview',
    '',
    'Isokinetic flow maintains $v_n = v_s$ during sampling (p45).',
    '',
    '**Components**',
    '- Sharp-edged nozzle (p46)',
    '- Flow-measuring device',
    '',
    '| Parameter | Value |',
    '| --- | --- |',
    '| Downstream | 8D |',
  ].join('\n');

  const formatted = formatTutorAnswerForClipboard(detailedMarkdown, [45, 46]);
  assert.match(formatted.plainText, /## Stack Sampling Overview/);
  assert.match(formatted.plainText, /\$v_n = v_s\$/);
  assert.match(formatted.plainText, /- Sharp-edged nozzle \(p46\)/);
  assert.match(formatted.plainText, /\| Parameter \| Value \|/);
  assert.match(formatted.plainText, /Source pages: 45, 46/);

  assert.match(formatted.html, /<h2/);
  assert.match(formatted.html, /<ul/);
  assert.match(formatted.html, /<table/);
  assert.match(formatted.html, /class="katex"/);
  assert.match(formatted.html, /Source pages:<\/strong> 45, 46/);
});

test('copyTutorAnswerToClipboard writes rich HTML+text when supported, falls back to writeText, and handles permission denial gracefully', async () => {
  class FakeClipboardItem {
    constructor(readonly items: Record<string, Blob>) {}
  }

  let writtenHtmlText = false;
  const htmlResult = await copyTutorAnswerToClipboard(
    '**1. Definition**\n\nBrief answer (p45).',
    [45],
    {
      ClipboardItemCtor: FakeClipboardItem as unknown as typeof ClipboardItem,
      clipboard: {
        write: async (items) => {
          writtenHtmlText = items.length === 1;
        },
        writeText: async () => {
          throw new Error('should not hit writeText');
        },
      },
    },
  );
  assert.equal(htmlResult.ok, true);
  assert.equal(htmlResult.mode, 'html_and_text');
  assert.equal(writtenHtmlText, true);

  let copiedPlain = '';
  const fallbackResult = await copyTutorAnswerToClipboard(
    'Fallback answer text.',
    [],
    {
      clipboard: {
        writeText: async (text) => {
          copiedPlain = text;
        },
      },
    },
  );
  assert.equal(fallbackResult.ok, true);
  assert.equal(fallbackResult.mode, 'plain_text');
  assert.equal(copiedPlain, 'Fallback answer text.');

  const deniedResult = await copyTutorAnswerToClipboard(
    'Denied permission test.',
    [],
    {
      clipboard: {
        writeText: async () => {
          const err = new Error('Permission denied');
          err.name = 'NotAllowedError';
          throw err;
        },
      },
    },
  );
  assert.equal(deniedResult.ok, false);
  assert.match(deniedResult.error || '', /permission was denied/i);
});

test('TutorShareModal renders privacy notice, share link input, Copy link, and Revoke link actions', () => {
  const html = renderToStaticMarkup(
    React.createElement(TutorShareModal, {
      isOpen: true,
      onClose: () => {},
      conversationTitle: 'Stack Sampling Notes',
      shareUrl: 'https://studymate.example/ai-tutor/share/abc12345678901234567890123456789012',
      loading: false,
      actionBusy: false,
      copied: false,
      error: '',
      onClearError: () => {},
      onCreateShare: () => {},
      onCopyLink: () => {},
      onNativeShare: () => {},
      onRevokeShare: () => {},
    }),
  );

  assert.match(html, /Share AI Tutor conversation/);
  assert.match(html, /read-only mode/i);
  assert.match(html, /original PDF files are never exposed/i);
  assert.match(html, /https:\/\/studymate\.example\/ai-tutor\/share\/abc123/);
  assert.match(html, /Copy link/);
  assert.match(html, /Revoke link/);
});

test('shareUrl resolves environment-configured public HTTPS URLs in production and supports localhost fallback in local dev', () => {
  // 1. Rejects placeholders & malformed inputs
  assert.equal(normalizePublicOriginUrl('MY_APP_URL'), null);
  assert.equal(normalizePublicOriginUrl('javascript:alert(1)'), null);

  // 2. Production with VITE_PUBLIC_APP_URL always uses configured public HTTPS URL even if windowOrigin is localhost
  const prodConfigured = buildAiTutorShareUrl('tok_abc123', {
    isProduction: true,
    env: { VITE_PUBLIC_APP_URL: 'https://studymate.example.com/extra-path/' },
    windowOrigin: 'http://localhost:3000',
  });
  assert.equal(prodConfigured, 'https://studymate.example.com/ai-tutor/share/tok_abc123');

  // 3. Production with Vercel bare hostname (VERCEL_PROJECT_PRODUCTION_URL) upgrades cleanly to https://
  const vercelProd = buildAiTutorShareUrl('tok_abc123', {
    isProduction: true,
    env: { VERCEL_PROJECT_PRODUCTION_URL: 'studymate-ai.vercel.app' },
    windowOrigin: 'http://localhost:3000',
  });
  assert.equal(vercelProd, 'https://studymate-ai.vercel.app/ai-tutor/share/tok_abc123');

  // 4. Production with runtime HTTPS origin (no explicit env var) uses deployed HTTPS domain cleanly
  const runtimeProd = resolveShareBaseUrl({
    isProduction: true,
    env: { APP_URL: 'MY_APP_URL' },
    windowOrigin: 'https://app.studymate-edu.org',
  });
  assert.equal(runtimeProd, 'https://app.studymate-edu.org');

  // 5. Local dev with no public env var configured allows localhost for local testing
  const localDevDefault = buildAiTutorShareUrl('tok_local', {
    isProduction: false,
    env: { APP_URL: 'MY_APP_URL' },
    windowOrigin: 'http://localhost:3000',
  });
  assert.equal(localDevDefault, 'http://localhost:3000/ai-tutor/share/tok_local');
  assert.equal(isLocalOriginUrl(localDevDefault), true);

  // 6. Local dev with VITE_PUBLIC_APP_URL set uses configured public URL so external devices can open it
  const localDevWithPublicEnv = buildAiTutorShareUrl('tok_remote', {
    isProduction: false,
    env: { VITE_PUBLIC_APP_URL: 'https://studymate.example.com' },
    windowOrigin: 'http://localhost:3000',
  });
  assert.equal(localDevWithPublicEnv, 'https://studymate.example.com/ai-tutor/share/tok_remote');
  assert.equal(isLocalOriginUrl(localDevWithPublicEnv), false);
});

test('resolveTutorEditMarks preserves original question standard or custom marks when editing', () => {
  assert.deepEqual(resolveTutorEditMarks('10 marks', '5'), { marks: '10' });
  assert.deepEqual(resolveTutorEditMarks('20 marks', '5'), { marks: 'custom', customMarks: 20 });
  assert.deepEqual(resolveTutorEditMarks(null, '7'), { marks: '7' });
});

test('formatTutorAnswerForClipboard supports copying with and without references across citations, formulas, nested lists, examples, and tables', async () => {
  const complexAnswer = [
    '## Control Techniques for Gaseous Pollutants',
    '',
    '- **Absorption:**',
    '  - Wet limestone scrubbing removes $\\text{SO}_2$ into $\\text{CaCO}_3$ slurry at pH 5.6 (p3).',
    '  - Efficiency reaches 96% when liquid-to-gas ratio exceeds (15 L/m³) (p3, p8).',
    '- **Adsorption:**',
    '  - Activated carbon beds capture VOC vapors; see also ISO standard reference on page 120 (p9).',
    '',
    '**Example:** Compare pressure drop $p(45)$ and $p_{45}$ against normal baseline (p8).',
    '',
    '| Technique | Target Gas | Temperature |',
    '| --- | --- | --- |',
    '| Combustion | $\\text{CO}$, VOCs | 750 C |',
  ].join('\n');

  const sourcePages = [3, 8, 9];

  // Option 1: Copy without references
  const withoutRefs = formatTutorAnswerForClipboard(complexAnswer, sourcePages, {
    includeReferences: false,
  });
  assert.doesNotMatch(withoutRefs.plainText, /\(p3\)/);
  assert.doesNotMatch(withoutRefs.plainText, /\(p3, p8\)/);
  assert.doesNotMatch(withoutRefs.plainText, /\(p8\)/);
  assert.doesNotMatch(withoutRefs.plainText, /\(p9\)/);
  assert.doesNotMatch(withoutRefs.plainText, /Source pages:/);
  assert.doesNotMatch(withoutRefs.html, /Source pages:/);

  // Preserve headings, nested indentation, formulas, numbers, parenthetical units, and educational "page 120" prose
  assert.match(withoutRefs.plainText, /^## Control Techniques for Gaseous Pollutants/m);
  assert.match(withoutRefs.plainText, / {2}- Wet limestone scrubbing removes \$\\text\{SO\}_2\$/);
  assert.match(withoutRefs.plainText, /\(15 L\/m³\)/);
  assert.match(withoutRefs.plainText, /on page 120\./);
  assert.match(withoutRefs.plainText, /\*\*Example:\*\* Compare pressure drop \$p\(45\)\$ and \$p_\{45\}\$ against normal baseline\./);
  assert.match(withoutRefs.plainText, /\| Combustion \| \$\\text\{CO\}\$, VOCs \| 750 C \|/);
  assert.match(withoutRefs.html, /<h2/);
  assert.match(withoutRefs.html, /<ul/);
  assert.match(withoutRefs.html, /<table/);
  assert.match(withoutRefs.html, /class="katex"/);

  // Option 2: Copy with references preserves every original citation and Source pages footer
  const withRefs = formatTutorAnswerForClipboard(complexAnswer, sourcePages, {
    includeReferences: true,
  });
  assert.match(withRefs.plainText, /\(p3\)/);
  assert.match(withRefs.plainText, /\(p3, p8\)/);
  assert.match(withRefs.plainText, /\(p9\)/);
  assert.match(withRefs.plainText, /\(p8\)/);
  assert.match(withRefs.plainText, /Source pages: 3, 8, 9$/);
  assert.match(withRefs.html, /<strong>Source pages:<\/strong> 3, 8, 9/);

  // Answers with no citations remain clean under both modes
  const noCitationAnswer = '## Binary Search\n\n- Time complexity is $O(\\log n)$.\n\n**Example:** Searching 1024 items takes at most 10 comparisons.';
  assert.equal(stripTutorCitationsFromMarkdown(noCitationAnswer, []), noCitationAnswer);
  assert.equal(formatTutorAnswerForClipboard(noCitationAnswer, [], { includeReferences: false }).plainText, noCitationAnswer);
  assert.equal(formatTutorAnswerForClipboard(noCitationAnswer, [], { includeReferences: true }).plainText, noCitationAnswer);

  // copyTutorAnswerToClipboard respects includeReferences: false on clipboard writeText
  let copiedWithoutRefs = '';
  const copyRes = await copyTutorAnswerToClipboard(
    complexAnswer,
    sourcePages,
    { includeReferences: false },
    {
      clipboard: {
        writeText: async (text) => {
          copiedWithoutRefs = text;
        },
      },
    },
  );
  assert.equal(copyRes.ok, true);
  assert.equal(copyRes.includeReferences, false);
  assert.doesNotMatch(copiedWithoutRefs, /\(p3\)|Source pages:/);
});

test('TutorCopyMenu renders both copy options and displays exact confirmation labels', () => {
  const openMenuHtml = renderToStaticMarkup(
    React.createElement(TutorCopyMenu, {
      messageId: 'msg-1',
      copiedState: null,
      hasReferences: true,
      defaultOpen: true,
      onCopy: async () => true,
    }),
  );
  assert.match(openMenuHtml, /role="menu"/);
  assert.match(openMenuHtml, /Copy without references/);
  assert.match(openMenuHtml, /Copy with references/);

  const copiedWithoutHtml = renderToStaticMarkup(
    React.createElement(TutorCopyMenu, {
      messageId: 'msg-1',
      copiedState: { messageId: 'msg-1', mode: 'without_references' },
      hasReferences: true,
      onCopy: async () => true,
    }),
  );
  assert.match(copiedWithoutHtml, /Copied without references/);

  const copiedWithHtml = renderToStaticMarkup(
    React.createElement(TutorCopyMenu, {
      messageId: 'msg-1',
      copiedState: { messageId: 'msg-1', mode: 'with_references' },
      hasReferences: true,
      onCopy: async () => true,
    }),
  );
  assert.match(copiedWithHtml, /Copied with references/);
});
