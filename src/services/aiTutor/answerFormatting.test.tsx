import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantMarkdown } from './AssistantMarkdown';
import { normalizeTutorAnswerFormatting } from './answerFormatting';
import { tutorFormattingGuidance } from '../../../supabase/functions/ai-tutor/answerGeneration.ts';

test('normalizes escaped formatting breaks without changing inline or fenced code', () => {
  const input = 'Intro\\n\\n**Advantages:**\\n- First\\n- Second\\n`const text = "\\n"`\\n```js\\nconst example = "\\n";\\n```';
  const normalized = normalizeTutorAnswerFormatting(input);
  assert.equal(normalized, 'Intro\n\n**Advantages:**\n- First\n- Second\n`const text = "\\n"`\n```js\\nconst example = "\\n";\\n```');
});

test('renders headings, paragraphs, lists, emphasis, and code safely', () => {
  const content = '## Summary\\nFirst paragraph.\\n\\n**Advantages**\\n- One item\\n- `inline()`\\n\\n1. First\\n2. Second\\n' + '```js\nconst value = "\\n";\n```';
  const html = renderToStaticMarkup(<AssistantMarkdown content={content} />);
  assert.match(html, /<h2/);
  assert.match(html, /<strong>Advantages<\/strong>/);
  assert.match(html, /<ul/);
  assert.match(html, /<ol/);
  assert.match(html, /<code[^>]*>inline\(\)<\/code>/);
  assert.match(html, /<pre/);
  assert.match(html, /const value = &quot;\\n&quot;;/);
});

test('renders previously saved answers with escaped newlines as Markdown', () => {
  const html = renderToStaticMarkup(<AssistantMarkdown content={'Saved answer\\n\\n- Saved point'} />);
  assert.match(html, /<p/);
  assert.match(html, /<ul/);
  assert.doesNotMatch(html, /\\\\n/);
});

test('separates inline Example markers onto standalone **Example:** blocks without altering code', () => {
  const input = 'Stacks use LIFO order. Example: Browser back history.\n```js\n// Example: keep intact\n```';
  const normalized = normalizeTutorAnswerFormatting(input);
  assert.match(normalized, /LIFO order\.\n\n\*\*Example:\*\* Browser back history\./);
  assert.match(normalized, /\/\/ Example: keep intact/);
});

test('renders comparison tables, nested bullets, distinct headings, code languages, and Example blocks', () => {
  const content = [
    '## Stack vs Queue',
    '',
    '### Key Differences',
    '',
    '| Feature | Stack | Queue |',
    '| --- | --- | --- |',
    '| Order | **LIFO** | **FIFO** |',
    '| Insert | `push()` | `enqueue()` |',
    '',
    '### Features',
    '- Linear data structure',
    '  - Dynamic memory allocation option',
    '',
    '**Example:** Undo history uses a stack.',
    '',
    '```python',
    'stack = [1, 2]',
    'print(stack.pop())',
    '```',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={content} />);
  assert.match(html, /<table/);
  assert.match(html, /<thead/);
  assert.match(html, /<th[^>]*>Feature<\/th>/);
  assert.match(html, /<td[^>]*><strong[^>]*>LIFO<\/strong><\/td>/);
  assert.match(html, /list-\[circle\]/);
  assert.match(html, /Dynamic memory allocation option/);
  assert.match(html, /border-l-indigo-500/);
  assert.match(html, />Example:<\/strong>/);
  assert.match(html, />python<\/div>/);
});

test('expands compressed inline numbered stack sampling response into separate headings, lists, and paragraphs while keeping citations', () => {
  const collapsedResponse =
    '1. Definition: Stack sampling is collecting representative samples from a stationary flue (p45). ' +
    '2. Purpose: - Determine pollutant emission rate (p45). - Evaluate control equipment efficiency (p46). ' +
    '3. Sampling Location and Traverse: Choose a point 8 diameters downstream and 2 diameters upstream (p46). ' +
    '4. Isokinetic Principle: Sampling velocity must match stack gas velocity $v_n = v_s$ (p46). ' +
    '5. Typical Stack Sampling Train Design: - Sharp-edged nozzle - Stainless-steel probe - Particulate collection device - Flow-measuring device - Vacuum pump. ' +
    '6. Particulate Collection Techniques: - Filtration - Wet or dry impingement - Impaction. ' +
    '7. Sampling Procedure: 1. Determine traverse points. 2. Leak-check the sampling train. 3. Collect sample isokinetically (p47). ' +
    '8. Conclusion: Accurate stack sampling ensures regulatory compliance (p47).';

  const normalized = normalizeTutorAnswerFormatting(collapsedResponse);
  assert.match(normalized, /\*\*1\. Definition\*\*\n\nStack sampling is collecting/);
  assert.match(normalized, /\*\*2\. Purpose\*\*\n\n- Determine pollutant emission rate \(p45\)\./);
  assert.match(normalized, /\*\*5\. Typical Stack Sampling Train Design\*\*\n\n- Sharp-edged nozzle/);
  assert.match(normalized, /\*\*7\. Sampling Procedure\*\*\n\n1\. Determine traverse points\.\n2\. Leak-check the sampling train\.\n3\. Collect sample isokinetically \(p47\)\./);
  assert.match(normalized, /\*\*8\. Conclusion\*\*\n\nAccurate stack sampling/);

  const html = renderToStaticMarkup(<AssistantMarkdown content={collapsedResponse} />);
  const headingMatches = html.match(/<h3/g) || [];
  assert.equal(headingMatches.length, 8);
  assert.match(html, /<strong>1\. Definition<\/strong>/);
  assert.match(html, /<strong>5\. Typical Stack Sampling Train Design<\/strong>/);
  assert.match(html, /<ul/);
  assert.match(html, /<ol/);
  assert.match(html, /class="katex"/);
  assert.match(html, /<msub>/);
  assert.match(html, /\(p45\)/);
  assert.match(html, /\(p46\)/);
  assert.match(html, /\(p47\)/);
});

test('renders standalone bold headings, display equations, nested bullets, and preserves short answers concisely', () => {
  const structuredMarkdown = [
    '**1. Definition**',
    '',
    'Isokinetic sampling ensures gas enters the nozzle at stack velocity (p46).',
    '',
    '$$\\eta = \\frac{C_{in} - C_{out}}{C_{in}} \\times 100$$',
    '',
    '**2. Particulate Collection Techniques**',
    '',
    '- Filtration',
    '  - Glass-fiber thimbles for hot flue gas',
    '- Wet or dry impingement',
    '- Impaction',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={structuredMarkdown} />);
  assert.match(html, /<h3[^>]*><strong>1\. Definition<\/strong><\/h3>/);
  assert.match(html, /<h3[^>]*><strong>2\. Particulate Collection Techniques<\/strong><\/h3>/);
  assert.match(html, /class="katex-display"/);
  assert.match(html, /η/);
  assert.match(html, /100/);
  assert.match(html, /list-\[circle\]/);
  assert.match(html, /\(p46\)/);
});

test('renders chemical formulas including escaped underscores, fractions, roots, and malformed LaTeX gracefully with KaTeX', () => {
  const sample = [
    'Primary pollutants include ($\\text{NO}\\_x$), $\\text{SO}_2$, and $\\text{CO}_2$ (p42).',
    '',
    'Velocity depends on $\\frac{a}{b}$ and $\\sqrt{x}$ along with $\\ce{H2SO4}$ acid mist.',
    '',
    'Malformed math $\\frac{1}{$ should not break surrounding text or citations (p43).',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={sample} />);
  // Renders real KaTeX elements (not raw $\text{NO}\_x$ or raw backslashes)
  assert.match(html, /class="katex"/);
  assert.doesNotMatch(html, /\$\\text\{NO\}\\_x\$/);
  assert.match(html, /<msub>.*NO.*x.*<\/msub>/s);
  assert.match(html, /<msub>.*SO.*2.*<\/msub>/s);
  assert.match(html, /<msub>.*CO.*2.*<\/msub>/s);
  assert.match(html, /<mfrac>/);
  assert.match(html, /<msqrt>/);
  // Previously saved history with escaped newline breaks also renders KaTeX
  const savedHistory = renderToStaticMarkup(
    <AssistantMarkdown content={'Stack gases include $\\text{NO}\\_x$ and $\\text{SO}_2$.\\n\\n- Measured at exit (p44).'} />,
  );
  assert.match(savedHistory, /class="katex"/);
  assert.match(savedHistory, /<ul/);
  assert.match(html, /citations \(p43\)\./);
});

test('heals JSON-mangled control characters, asterisks, and HTML entities in chemical formulas and math without breaking intraword underscores', () => {
  // Simulates historical corrupted strings:
  // - literal <TAB> from \text parsed as JSON \t
  // - "$ ext{SO}*2$" and "$ ext{NO}*&#x78;$"
  // - literal <FF> from \frac parsed as JSON \f
  // - bold-wrapped **$\frac{a}{b}$**, inline \[E = mc^2\], \neq / \nabla / \nu + Unicode SO₂, NOₓ, CO, CO₂, H₂SO₄
  const corruptedAndMixed = [
    'Gases include ($\text{SO}_2$ -> actual tab: $\u0009ext{SO}_2$), ($ ext{SO}*2$), ($ ext{NO}*&#x78;$), and Unicode SO₂, NOₓ, CO, CO₂, H₂SO₄.',
    '',
    'Equations: **$\\frac{a}{b}$**, $\\sqrt{x}$, **$\\u000crac{1}{2}$**, $\\nabla \\cdot E \\neq 0$, \\[E = mc^2\\], and scalar speed v_n = v_s.',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={corruptedAndMixed} />);

  // No corrupted remnants left in output
  assert.doesNotMatch(html, /\$ ext\{/);
  assert.doesNotMatch(html, /\*2\$/);
  assert.doesNotMatch(html, /\*&#x78;/);
  assert.doesNotMatch(html, /&#x78;/);
  assert.doesNotMatch(html, /[\u0009\u000c]/);
  // Intraword variable names like v_n = v_s must NOT become italic <em> tags
  assert.doesNotMatch(html, /<em>n = v<\/em>/);
  assert.match(html, /v_n = v_s/);
  // Valid Unicode formulas & real KaTeX equations render cleanly
  assert.match(html, /SO₂/);
  assert.match(html, /NOₓ/);
  assert.match(html, /CO₂/);
  assert.match(html, /H₂SO₄/);
  assert.match(html, /<mfrac>/);
  assert.match(html, /<msqrt>/);
  assert.match(html, /mc.*2/);
  // Bold wrapper retains rendered KaTeX instead of raw $\frac{a}{b}$
  assert.doesNotMatch(html, /\*\*.*mfrac/);
});

test('splits semicolon-separated multi-action bullet points into nested or peer bullets while preserving math, citations, entities, and code', () => {
  const raw = [
    '### Control Measures',
    '',
    '- **Ventilation** – Install exhaust fans in kitchens and bathrooms; use balanced mechanical ventilation with heat recovery (MVHR) to dilute pollutants while conserving energy (p14)',
    '- Use wet scrubbers for SO₂ (with limestone; CaCO₃); capture VOCs on activated carbon beds (p15)',
    '- **Efficiency** – Formula $\\eta = 1 - C_{out}/C_{in}$; maintain regular &amp; preventive filter checks.',
    '',
    '**Example:** Residential kitchen retrofits reduce indoor NO₂ levels.',
    '',
    '```python',
    'a = 1; b = 2',
    '```',
  ].join('\n');

  const normalized = normalizeTutorAnswerFormatting(raw);
  assert.match(
    normalized,
    /- \*\*Ventilation:\*\*\n  - Install exhaust fans in kitchens and bathrooms\.\n  - Use balanced mechanical ventilation with heat recovery \(MVHR\) to dilute pollutants while conserving energy \(p14\)\./,
  );
  // Semicolon inside parentheses "(with limestone; CaCO₃)" must stay intact while top-level splits
  assert.match(
    normalized,
    /- Use wet scrubbers for SO₂ \(with limestone; CaCO₃\)\.\n- Capture VOCs on activated carbon beds \(p15\)\./,
  );
  // HTML entity &amp; and code block semicolons must remain intact
  assert.match(normalized, /a = 1; b = 2/);
  assert.match(normalized, /regular &amp; preventive filter checks\./);

  const html = renderToStaticMarkup(<AssistantMarkdown content={raw} />);
  assert.match(html, /<strong>Ventilation:<\/strong>/);
  assert.match(html, /list-\[circle\]/);
  assert.match(html, /border-l-indigo-500/);
  assert.match(html, /class="katex"/);

  // Prompt instructions explicitly enforce semicolon avoidance across 2, 5, 10, and 15 mark tiers
  for (const marks of [2, 5, 10, 15]) {
    const guidance = tutorFormattingGuidance(marks);
    assert.match(guidance, /semicolon/i);
  }
});

test('keeps sequential 1..10 numbering across loose ordered lists, interrupted blocks, MCQ options, and repeated-1 repair', () => {
  const looseOrdered = Array.from({ length: 10 }, (_, idx) => `${idx + 1}. Step number ${idx + 1}`).join('\n\n');
  const looseHtml = renderToStaticMarkup(<AssistantMarkdown content={looseOrdered} />);
  const olCount = (looseHtml.match(/<ol/g) || []).length;
  const liCount = (looseHtml.match(/<li/g) || []).length;
  assert.equal(olCount, 1);
  assert.equal(liCount, 10);

  const interrupted = '1. First point\n\nParagraph in between.\n\n2. Second point\n3. Third point';
  const interruptedHtml = renderToStaticMarkup(<AssistantMarkdown content={interrupted} />);
  assert.match(interruptedHtml, /<ol[^>]*start="2"/);

  const repeatedMcqs = [
    '1. First question?',
    'A) Alpha  ',
    'B) Beta  ',
    'C) Gamma  ',
    'D) Delta',
    '**Answer:** A) Alpha',
    '',
    '1. Second question?',
    'A) One  ',
    'B) Two  ',
    'C) Three  ',
    'D) Four',
    '**Answer:** B) Two',
    '',
    '1. Third question?',
    'A) Red  ',
    'B) Blue  ',
    'C) Green  ',
    'D) Yellow',
    '**Answer:** C) Green',
  ].join('\n');

  const normalizedMcqs = normalizeTutorAnswerFormatting(repeatedMcqs);
  assert.match(normalizedMcqs, /\*\*1\. Question\*\*\n\nFirst question\?/);
  assert.match(normalizedMcqs, /\*\*2\. Question\*\*\n\nSecond question\?/);
  assert.match(normalizedMcqs, /\*\*3\. Question\*\*\n\nThird question\?/);

  const separateLists = [
    '### Advantages',
    '1. Fast lookups',
    '2. Low latency',
    '',
    '### Disadvantages',
    '1. High memory usage',
    '2. Complex setup',
  ].join('\n');
  const normalizedSeparate = normalizeTutorAnswerFormatting(separateLists);
  assert.match(normalizedSeparate, /### Advantages\n+1\. Fast lookups\n2\. Low latency/);
  assert.match(normalizedSeparate, /### Disadvantages\n+1\. High memory usage\n2\. Complex setup/);

  const formattedMcq = [
    '**Question 1.** What is 2 + 2?',
    '',
    'A) 3',
    '',
    'B) 4',
    '',
    'C) 5',
    '',
    'D) 6',
    '',
    '**Answer:** B) 4',
    '',
    '**Explanation:** Adding 2 and 2 yields 4 by basic integer addition.',
    '',
    '---',
    '',
    '**Question 2.** Next?',
  ].join('\n');
  const formattedHtml = renderToStaticMarkup(<AssistantMarkdown content={formattedMcq} />);
  assert.match(formattedHtml, /data-testid="mcq-block-1"/);
  assert.match(formattedHtml, /<strong>1\. Question<\/strong>/);
  assert.match(formattedHtml, /<strong>Options:<\/strong>/);
  assert.match(formattedHtml, /<span[^>]*>A\)<\/span>[\s\S]*3[\s\S]*<span[^>]*>B\)<\/span>[\s\S]*4[\s\S]*<span[^>]*>C\)<\/span>[\s\S]*5[\s\S]*<span[^>]*>D\)<\/span>[\s\S]*6/);
  assert.match(formattedHtml, /<strong>Answer:<\/strong>[\s\S]*B\) 4/);
  assert.match(formattedHtml, /<strong>Explanation:<\/strong>/);
  assert.match(formattedHtml, /<hr/);

  // Unwraps nested/bulleted options and splits combined inline options onto blank-spaced lines
  const messyMcq = [
    'Question 1. All engineers are architects. Some architects are artists. Therefore, some engineers are artists. A) True B) False C) Cannot be determined D) Both A and B',
    '**Answer:** C) Cannot be determined',
    '',
    'Question 1. Second sample with nested bullets:',
    '  - A) Option one',
    '  * B) Option two',
    '- C. Option three',
    '  - D) Option four',
  ].join('\n');
  const cleanedMcq = normalizeTutorAnswerFormatting(messyMcq);
  assert.match(cleanedMcq, /\*\*1\. Question\*\*\n\nAll engineers are architects\. Some architects are artists\. Therefore, some engineers are artists\.\n\n\*\*Options:\*\*\n\nA\) True\n\nB\) False\n\nC\) Cannot be determined\n\nD\) Both A and B/);
  assert.match(cleanedMcq, /\*\*2\. Question\*\*\n\nSecond sample with nested bullets:\n\n\*\*Options:\*\*\n\nA\) Option one\n\nB\) Option two\n\nC\) Option three\n\nD\) Option four/);
  const cleanedHtml = renderToStaticMarkup(<AssistantMarkdown content={messyMcq} />);
  assert.doesNotMatch(cleanedHtml, /<ul/);
  assert.doesNotMatch(cleanedHtml, /<li/);
  assert.match(cleanedHtml, /data-testid="mcq-block-1"/);
  assert.match(cleanedHtml, /data-testid="mcq-block-2"/);
  assert.match(cleanedHtml, /<span[^>]*>A\)<\/span>[\s\S]*True[\s\S]*<span[^>]*>B\)<\/span>[\s\S]*False[\s\S]*<span[^>]*>C\)<\/span>[\s\S]*Cannot be determined[\s\S]*<span[^>]*>D\)<\/span>[\s\S]*Both A and B/);

  // Biology binomials without A/B option sets remain intact
  assert.equal(normalizeTutorAnswerFormatting('C. elegans is a nematode.'), 'C. elegans is a nematode.');
});

test('safely decodes &#x20; and double-encoded &#x26;#x20; entities, cleans bold MCQ headings and whitespace, and preserves LaTeX/formulas/code/citations', () => {
  const pollutedResponse = [
    '**&#x20; 1. Question:** All engineers are architects. Some architects are artists. Therefore, some engineers are artists. (p12)',
    '',
    'A) True&#x20;',
    '',
    'B) False&#x26;#x20;&nbsp;',
    '',
    'C)   Cannot be determined  ',
    '',
    'D) Both A and B&#32;',
    '',
    '**Answer:** C) Cannot be determined&#x20;',
    '',
    '**Explanation:** Consider $\\text{H}_2\\text{O}$ and $\\frac{x}{y}$ plus regular &amp; careful reasoning with `const raw = "&#x20;";` (p12).',
    '',
    '**&#x26;#x20; 1. Question:** Second question with formula CO₂ and equation $E = mc^2$.',
    '',
    'A) Alpha',
    '',
    'B) Beta',
    '',
    'C) Gamma',
    '',
    'D) Delta',
    '',
    '**Answer:** A) Alpha',
    '',
    '**Explanation:** Verified step by step without any raw HTML entities.',
  ].join('\n');

  const normalized = normalizeTutorAnswerFormatting(pollutedResponse);
  const proseWithoutInlineCode = normalized.replace(/`[^`]+`/g, '');
  assert.doesNotMatch(proseWithoutInlineCode, /&#x20;|&#x26;|&#32;|&nbsp;/);
  assert.match(normalized, /\*\*1\. Question\*\*\n\nAll engineers are architects/);
  assert.match(normalized, /\*\*2\. Question\*\*\n\nSecond question with formula CO₂/);
  assert.match(normalized, /\*\*Options:\*\*\n\nA\) True\n\nB\) False\n\nC\) Cannot be determined\n\nD\) Both A and B\n/);
  // Preserves code block entities, LaTeX, citations, and standalone &amp;
  assert.match(normalized, /with `const raw = "&#x20;";` \(p12\)/);
  assert.match(normalized, /\$\\frac\{x\}\{y\}\$/);
  assert.match(normalized, /\(p12\)/);
  assert.match(normalized, /regular &amp; careful reasoning/);

  const html = renderToStaticMarkup(<AssistantMarkdown content={pollutedResponse} />);
  const htmlWithoutCode = html.replace(/<code>[\s\S]*?<\/code>/g, '');
  assert.doesNotMatch(htmlWithoutCode, /&#x20;|&#x26;#x20;|&nbsp;/);
  assert.match(html, /data-testid="mcq-block-1"/);
  assert.match(html, /<strong>1\. Question<\/strong>/);
  assert.match(html, /All engineers are architects/);
  assert.match(html, /data-testid="mcq-block-2"/);
  assert.match(html, /<strong>2\. Question<\/strong>/);
  assert.match(html, /Second question/);
  assert.match(html, /<span[^>]*>A\)<\/span>[\s\S]*True[\s\S]*<span[^>]*>B\)<\/span>[\s\S]*False[\s\S]*<span[^>]*>C\)<\/span>[\s\S]*Cannot be determined[\s\S]*<span[^>]*>D\)<\/span>[\s\S]*Both A and B/);
  assert.match(html, /<mfrac>/);
  assert.match(html, /<code[^>]*>const raw = &quot;&amp;#x20;&quot;;<\/code>/);
});

test('unescapes literal \\n, \\`\\`\\`, and \\*\\* while stripping ASCII boxes and orphan Diagram Overview/Illustrative Diagram headings cleanly', () => {
  const escapedMangledSavedResponse = [
    '\\*\\*Diagram Overview\\*\\*\\n\\n',
    '\\#\\#\\# Illustrative Diagram\\n\\n',
    '\\`\\`\\`text\\n',
    '+-----------------+\\n',
    '|     Boiler      |\\n',
    '+--------+--------+\\n',
    '         |\\n',
    '+--------v--------+\\n',
    '|     Turbine     |\\n',
    '+-----------------+\\n',
    '\\`\\`\\`\\n\\n',
    '\\*\\*Key Principle:\\*\\* Thermal efficiency obeys $\\eta \\neq 1$ with $\\nu = 50\\text{ Hz}$ and $\\text{H}_2\\text{O}$ steam phase change (p12).',
  ].join('');

  const html = renderToStaticMarkup(<AssistantMarkdown content={escapedMangledSavedResponse} />);
  const htmlWithoutKatexAnnotation = html.replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '');
  assert.doesNotMatch(htmlWithoutKatexAnnotation, /\\n/);
  assert.doesNotMatch(htmlWithoutKatexAnnotation, /\\\*\\\*/);
  assert.doesNotMatch(htmlWithoutKatexAnnotation, /\\`/);
  assert.doesNotMatch(html, /Diagram Overview/);
  assert.doesNotMatch(html, /Illustrative Diagram/);
  assert.doesNotMatch(html, /\+---/);
  assert.doesNotMatch(html, /Boiler/);
  assert.match(html, /<strong>Key Principle:<\/strong>/);
  assert.match(html, /\(p12\)/);
  assert.match(html, /katex/);
});

test('renders fenced code/text blocks with light-theme colors by default and dark-theme variants for dark mode', () => {
  const sample = [
    'In code this could look like:',
    '',
    '```text',
    'head -> [A | next->B | prev<-null] <-> [B | next->C | prev<-A] <- tail',
    '```',
  ].join('\n');

  const html = renderToStaticMarkup(<AssistantMarkdown content={sample} />);
  assert.match(html, /class="my-3\.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"/);
  assert.match(html, /class="border-b border-slate-200 bg-slate-100\/80 px-3 py-1 text-\[10px\] font-semibold uppercase tracking-wider text-slate-600 dark:border-slate-800 dark:bg-slate-900\/80 dark:text-slate-400">text<\/div>/);
  assert.match(html, /<pre class="overflow-x-auto p-3 text-xs text-slate-700 dark:text-slate-100"><code>/);
});
