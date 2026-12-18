const MANGLED_TAB_LATEX_PATTERN =
  /\t(?=(?:ext(?:bf|it|rm|tt|sf)?|heta|imes|au|an|o(?:\b|[^a-zA-Z])|ilde|riangle|op|herefore|ext\{))/g;
const MANGLED_FF_LATEX_PATTERN = /\f(?=(?:rac(?:\b|\{)|orall\b|lat\b|rown\b|loor))/g;
const MANGLED_BS_LATEX_PATTERN = /\u0008(?=(?:eta\b|ar\b|inom\b|egin\b|ig(?:cup|cap|vee|wedge|oplus)?\b|ullet\b|mod\b))/g;
const MANGLED_CR_LATEX_PATTERN = /\r(?!\n)(?=(?:ho\b|ight(?:arrow)?\b|angle\b|ceil\b|floor\b))/g;

function unwrapDoubleEncodedEntities(text: string): string {
  let current = text;
  // Iteratively unwrap double/triple encoded prefixes like &#x26;#x20; or &amp;nbsp;
  // only when immediately followed by another entity reference so standalone &amp; stays intact.
  for (let pass = 0; pass < 3; pass += 1) {
    const next = current.replace(
      /(?:&#x0*26;|&#0*38;|&amp;)(?=(?:#x[0-9a-fA-F]{1,6}|#\d{1,5}|nbsp|ensp|emsp|thinsp|ZeroWidthSpace|quot|apos|lsquo|rsquo|ldquo|rdquo|ndash|mdash);)/gi,
      '&',
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

function decodeSafeHexEntitiesInMath(expr: string): string {
  return unwrapDoubleEncodedEntities(expr)
    .replace(/&#x([0-9a-fA-F]{1,4});/g, (full, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (code === 0xa0 || (code >= 0x2000 && code <= 0x200a)) return ' ';
      if (code === 0x200b) return '';
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : full;
    })
    .replace(/&#(\d{1,4});/g, (full, dec: string) => {
      const code = Number.parseInt(dec, 10);
      if (code === 160 || (code >= 8192 && code <= 8202)) return ' ';
      if (code === 8203) return '';
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : full;
    })
    .replace(/&(?:nbsp|ensp|emsp|thinsp);/gi, ' ')
    .replace(/&ZeroWidthSpace;/gi, '');
}

const SAFE_NAMED_PROSE_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  zerowidthspace: '',
  quot: '"',
  apos: "'",
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  ndash: '–',
  mdash: '—',
};

const SAFE_PROSE_CHAR_CODES = new Set([
  32, // space
  34, // "
  39, // '
  40, // (
  41, // )
  44, // ,
  45, // -
  46, // .
  47, // /
  58, // :
  59, // ;
  63, // ?
  160, // nbsp
]);

function decodeSafeProseEntitiesSegment(segment: string): string {
  const unwrapped = unwrapDoubleEncodedEntities(segment);
  return unwrapped
    .replace(/&#x([0-9a-fA-F]{1,4});/gi, (full, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (code === 0x200b) return '';
      if (code >= 0x2000 && code <= 0x200a) return ' ';
      if (code === 0xa0 || code === 0x20) return ' ';
      return SAFE_PROSE_CHAR_CODES.has(code) ? String.fromCharCode(code) : full;
    })
    .replace(/&#(\d{1,4});/g, (full, dec: string) => {
      const code = Number.parseInt(dec, 10);
      if (code === 8203) return '';
      if (code >= 8192 && code <= 8202) return ' ';
      if (code === 160 || code === 32) return ' ';
      return SAFE_PROSE_CHAR_CODES.has(code) ? String.fromCharCode(code) : full;
    })
    .replace(/&([A-Za-z]+);/g, (full, name: string) => {
      const replacement = SAFE_NAMED_PROSE_ENTITIES[name.toLowerCase()];
      return replacement !== undefined ? replacement : full;
    });
}

/**
 * Safely decodes whitespace, zero-width, double-encoded entity wrappers, and benign
 * punctuation entities outside fenced/inline code blocks and math delimiters, while
 * preserving LaTeX, HTML-sensitive symbols (&amp;, &lt;, &gt;), and citations.
 */
export function decodeSafeHtmlEntitiesInText(text: string): string {
  if (!text || (!text.includes('&') && !text.includes('&#'))) return text;

  const protectedTokenPattern =
    /(```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`\n]+?`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\d+(?:[.,]\d+)?(?:\s|$))[^$\n]+?\$)/g;

  let out = '';
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = protectedTokenPattern.exec(text))) {
    if (match.index > cursor) {
      out += decodeSafeProseEntitiesSegment(text.slice(cursor, match.index));
    }
    out += match[0];
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) {
    out += decodeSafeProseEntitiesSegment(text.slice(cursor));
  }
  return out;
}

function repairMathExpressionBody(body: string): string {
  let repaired = decodeSafeHexEntitiesInMath(body);

  // Restore JSON control-char escapes inside LaTeX math spans (\t -> \t, \f -> \f, etc.)
  repaired = repaired
    .replace(/\u0009/g, '\\t')
    .replace(/\u000c/g, '\\f')
    .replace(/\u0008/g, '\\b')
    .replace(/\r(?!\n)/g, '\\r')
    .replace(/\n(?=(?:eq|abla|u\b|ot\b|atural|ewline|less|gtr|leftarrow|rightarrow|subseteq|supseteq))/g, '\\n');

  // Heal historical corrupted "\text{...}" where leading "\t" became spaces ("$ ext{SO}*2$")
  repaired = repaired.replace(/(?:^\s*|\s+)ext(?=\{[^{}]+\})/g, (m) => (m.startsWith(' ') && !/^\s+$/.test(m) ? ' \\text' : '\\text'));
  repaired = repaired.replace(/^\s*ext(?=\{[^{}]+\})/g, '\\text');
  repaired = repaired.replace(/(\s)ext(?=\{[^{}]+\})/g, '$1\\text');
  repaired = repaired.replace(/(?:^|\s)rac(?=\{[^{}]+\}\{[^{}]+\})/g, (m) => (m.startsWith(' ') ? ' \\frac' : '\\frac'));

  // Heal underscores previously corrupted into asterisks inside chemical/math expressions ("SO}*2" -> "SO}_2")
  repaired = repaired.replace(/(\\[a-zA-Z]+\{[^{}]+\}|[A-Za-z0-9}])\*([A-Za-z0-9]{1,3}|{[^{}]+})(?![A-Za-z0-9]*\*)/g, '$1_$2');

  return repaired.trim();
}

/**
 * Repairs LaTeX commands corrupted when JSON.parse interprets single-backslash escapes
 * (e.g. "\text" -> "<TAB>ext", "\frac" -> "<FF>rac", "\beta" -> "<BS>eta", "\rho" -> "<CR>ho")
 * as well as malformed saved math blocks like "$ ext{SO}*2$" or "$ ext{NO}*&#x78;".
 */
export function repairMangledLatexControlChars(text: string): string {
  if (!text) return text;

  let output = decodeSafeHtmlEntitiesInText(text)
    .replace(MANGLED_TAB_LATEX_PATTERN, '\\t')
    .replace(MANGLED_FF_LATEX_PATTERN, '\\f')
    .replace(MANGLED_BS_LATEX_PATTERN, '\\b')
    .replace(MANGLED_CR_LATEX_PATTERN, '\\r');

  // Repair inside explicit display and inline math delimiters
  output = output.replace(
    /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\d+(?:[.,]\d+)?(?:\s|$))[^$\n]+?\$)/g,
    (segment) => {
      if (segment.startsWith('$$') && segment.endsWith('$$')) {
        return `$$${repairMathExpressionBody(segment.slice(2, -2))}$$`;
      }
      if (segment.startsWith('\\[') && segment.endsWith('\\]')) {
        return `\\[${repairMathExpressionBody(segment.slice(2, -2))}\\]`;
      }
      if (segment.startsWith('\\(') && segment.endsWith('\\)')) {
        return `\\(${repairMathExpressionBody(segment.slice(2, -2))}\\)`;
      }
      if (segment.startsWith('$') && segment.endsWith('$')) {
        return `$${repairMathExpressionBody(segment.slice(1, -1))}$`;
      }
      return segment;
    },
  );

  return output;
}

const VALID_JSON_ESCAPE_FOLLOWERS = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't', 'u']);
const LATEX_COMMAND_WITH_JSON_COLLISION = /^(?:text(?:bf|it|rm|tt|sf)?|theta|times|tau|tan|tilde|triangle|frac|forall|beta|bar|binom|begin|rho|right(?:arrow)?|rangle|neq|nabla|nu\b|not\b)/;

/**
 * Repairs unescaped single-backslash LaTeX commands inside raw JSON string literals
 * before calling JSON.parse so sequences like "$\sqrt{x}$", "$\text{SO}_2$", or "$\frac{a}{b}$"
 * neither throw SyntaxError nor silently turn into TAB/FF/BS/CR control bytes.
 */
export function repairLatexEscapesInRawJson(rawJson: string): string {
  let out = '';
  let inString = false;
  let i = 0;

  while (i < rawJson.length) {
    const ch = rawJson[i];

    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      i += 1;
      continue;
    }

    if (ch === '"') {
      out += ch;
      inString = false;
      i += 1;
      continue;
    }

    if (ch !== '\\') {
      out += ch;
      i += 1;
      continue;
    }

    const next = rawJson[i + 1];
    if (next === undefined) {
      out += '\\\\';
      i += 1;
      continue;
    }

    // Already-escaped slash or quote: preserve pair verbatim
    if (next === '\\' || next === '"' || next === '/') {
      out += ch + next;
      i += 2;
      continue;
    }

    // Valid \uXXXX hex escape
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(rawJson.slice(i + 2, i + 6))) {
      out += rawJson.slice(i, i + 6);
      i += 6;
      continue;
    }

    // Collision escapes like \text, \theta, \times, \frac, \beta, \rho, \right, \neq, \nabla:
    // double-escape the backslash so JSON.parse yields literal "\text", "\frac", etc.
    const restFromEscape = rawJson.slice(i + 1, i + 24);
    if (VALID_JSON_ESCAPE_FOLLOWERS.has(next)) {
      if (next !== 'u' && LATEX_COMMAND_WITH_JSON_COLLISION.test(restFromEscape)) {
        out += '\\\\' + next;
        i += 2;
        continue;
      }
      if (next === 'u') {
        // Invalid \u (not followed by 4 hex digits, e.g. "\upsilon" or "\underbrace")
        out += '\\\\u';
        i += 2;
        continue;
      }
      out += ch + next;
      i += 2;
      continue;
    }

    // Unrecognized JSON escape (e.g. "\sqrt", "\sigma", "\alpha", "\ce", "\{", "\(", "\)"):
    // double-escape so JSON.parse preserves the LaTeX command instead of throwing SyntaxError.
    out += '\\\\' + next;
    i += 2;
  }

  return out;
}
