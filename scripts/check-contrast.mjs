#!/usr/bin/env node
/**
 * Aiolus WCAG 2.2 AA Contrast & Design-Token CI Gate
 *
 * Pure Node.js ESM script (zero npm dependencies):
 * 1. Parses apps/web/src/styles/tokens.css directly for Light and Dark themes.
 * 2. Computes exact WCAG 2.2 relative luminance & contrast ratios for all
 *    required semantic foreground/background pairs.
 * 3. Scans apps/web/src/components/**\/*.css to fail if any hard-coded hex,
 *    rgb(), rgba(), hsl(), or hsla() color appears outside tokens.css.
 *
 * Exit code: 0 on full pass, 1 on any contrast or hard-coded color failure.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TOKENS_CSS_PATH = path.join(REPO_ROOT, 'apps', 'web', 'src', 'styles', 'tokens.css');
const COMPONENTS_DIR = path.join(REPO_ROOT, 'apps', 'web', 'src', 'components');

/** Required semantic token pairs and WCAG 2.2 minimum contrast ratios. */
const REQUIRED_PAIRS = [
  { fg: '--text', bg: '--bg', min: 4.5 },
  { fg: '--text', bg: '--surface', min: 4.5 },
  { fg: '--text', bg: '--surface-2', min: 4.5 },
  { fg: '--text-muted', bg: '--bg', min: 4.5 },
  { fg: '--text-muted', bg: '--surface', min: 4.5 },
  { fg: '--text-muted', bg: '--surface-2', min: 4.5 },
  { fg: '--primary', bg: '--surface', min: 4.5 },
  { fg: '--primary', bg: '--bg', min: 4.5 },
  { fg: '--primary-ink', bg: '--primary', min: 4.5 },
  { fg: '--primary-ink', bg: '--primary-hover', min: 4.5 },
  { fg: '--border', bg: '--surface', min: 3.0 },
  { fg: '--focus-ring', bg: '--surface', min: 3.0 },
  { fg: '--risk-1', bg: '--surface', min: 4.5 },
  { fg: '--risk-2', bg: '--surface', min: 4.5 },
  { fg: '--risk-3', bg: '--surface', min: 4.5 },
  { fg: '--risk-4', bg: '--surface', min: 4.5 },
  { fg: '--risk-5', bg: '--surface', min: 4.5 },
  { fg: '--risk-1', bg: '--risk-1-bg', min: 4.5 },
  { fg: '--risk-2', bg: '--risk-2-bg', min: 4.5 },
  { fg: '--risk-3', bg: '--risk-3-bg', min: 4.5 },
  { fg: '--risk-4', bg: '--risk-4-bg', min: 4.5 },
  { fg: '--risk-5', bg: '--risk-5-bg', min: 4.5 },
  { fg: '--unavailable', bg: '--surface', min: 4.5 },
  { fg: '--unavailable', bg: '--unavailable-bg', min: 4.5 },
];

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Parses top-level CSS rule blocks (skipping nested @media / @supports / @keyframes
 * at-rules) and extracts custom properties (`--name: value;`) for light and dark themes.
 */
function parseThemeTokens(cssText) {
  const clean = stripCssComments(cssText);
  const light = {};
  const dark = {};

  let i = 0;
  const len = clean.length;

  while (i < len) {
    // Skip whitespace and stray semicolons
    while (i < len && /[\s;]/.test(clean[i])) i++;
    if (i >= len) break;

    const openBrace = clean.indexOf('{', i);
    if (openBrace === -1) break;

    const prelude = clean.slice(i, openBrace).trim();

    // Find matching closing brace with nesting awareness
    let depth = 1;
    let j = openBrace + 1;
    while (j < len && depth > 0) {
      if (clean[j] === '{') depth++;
      else if (clean[j] === '}') depth--;
      j++;
    }

    const body = clean.slice(openBrace + 1, j - 1);
    i = j;

    // Skip at-rules (@media, @supports, @layer, @keyframes, etc.)
    if (prelude.startsWith('@')) {
      continue;
    }

    const selectors = prelude
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    // Exclude negated selectors like :root:not([data-theme="light"])
    const positiveSelectors = selectors.filter((s) => !/:not\s*\(/.test(s));

    const isDark = positiveSelectors.some((s) =>
      /\[data-theme\s*=\s*["']?dark["']?\]/.test(s),
    );
    const isLight = positiveSelectors.some(
      (s) =>
        s === ':root' ||
        /\[data-theme\s*=\s*["']?light["']?\]/.test(s),
    );

    if (!isLight && !isDark) {
      continue;
    }

    const propRegex = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let propMatch;
    while ((propMatch = propRegex.exec(body)) !== null) {
      const name = propMatch[1].trim();
      const value = propMatch[2].trim();
      if (isLight && !isDark) {
        light[name] = value;
      } else if (isDark && !isLight) {
        dark[name] = value;
      } else {
        light[name] = value;
        dark[name] = value;
      }
    }
  }

  // Dark theme inherits any non-overridden :root base tokens.
  return {
    light,
    dark: { ...light, ...dark },
  };
}

function parseHexColor(value) {
  const trimmed = value.trim();
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('').map((ch) => parseInt(ch + ch, 16));
    return { r, g, b };
  }
  const longMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (longMatch) {
    const hex = longMatch[1];
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  return null;
}

/** WCAG 2.2 relative luminance (sRGB linearization threshold 0.04045). */
function channelToLinear(channel8Bit) {
  const s = channel8Bit / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb) {
  return (
    0.2126 * channelToLinear(rgb.r) +
    0.7152 * channelToLinear(rgb.g) +
    0.0722 * channelToLinear(rgb.b)
  );
}

function contrastRatio(fgRgb, bgRgb) {
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function collectCssFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectCssFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Scans CSS files for hard-coded hex or rgb()/rgba()/hsl()/hsla() color values
 * inside CSS declarations (after stripping comments).
 */
function scanComponentCssForHardcodedColors(componentsDir) {
  const files = collectCssFiles(componentsDir);
  const violations = [];

  const hexValueRegex = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})(?![0-9a-fA-F_-])/g;
  const funcColorRegex = /\b(?:rgba?|hsla?)\s*\(/gi;

  for (const filePath of files) {
    const raw = fs.readFileSync(filePath, 'utf8');
    // Replace comment content with spaces/newlines to preserve accurate line numbers
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
      comment.replace(/[^\n]/g, ' '),
    );
    const lines = stripped.split(/\r?\n/);

    lines.forEach((line, idx) => {
      const colonIdx = line.indexOf(':');
      // Only inspect declaration values (right side of ':') or continuation lines
      const valuePortion = colonIdx >= 0 ? line.slice(colonIdx + 1) : line;

      // Ignore CSS selector lines ending with '{' when there is no property declaration
      if (colonIdx === -1 && line.includes('{')) {
        return;
      }

      const hexMatches = valuePortion.match(hexValueRegex) ?? [];
      const funcMatches = valuePortion.match(funcColorRegex) ?? [];
      const found = [...hexMatches, ...funcMatches];

      if (found.length > 0) {
        violations.push({
          file: path.relative(REPO_ROOT, filePath),
          line: idx + 1,
          matches: found,
          snippet: line.trim(),
        });
      }
    });
  }

  return { scannedCount: files.length, violations };
}

function pad(str, len) {
  const s = String(str);
  return s.length >= len ? s : s + ' '.repeat(len - s.length);
}

function main() {
  if (!fs.existsSync(TOKENS_CSS_PATH)) {
    console.error(`[FAIL] Tokens file not found: ${TOKENS_CSS_PATH}`);
    process.exit(1);
  }

  const tokensCss = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
  const themes = parseThemeTokens(tokensCss);

  let hasFailures = false;
  const rows = [];

  for (const [themeName, tokens] of [
    ['light', themes.light],
    ['dark', themes.dark],
  ]) {
    for (const pair of REQUIRED_PAIRS) {
      const fgRaw = tokens[pair.fg];
      const bgRaw = tokens[pair.bg];

      if (!fgRaw || !bgRaw) {
        hasFailures = true;
        rows.push({
          theme: themeName,
          pair: `${pair.fg} / ${pair.bg}`,
          fg: fgRaw ?? 'MISSING',
          bg: bgRaw ?? 'MISSING',
          ratio: 'N/A',
          min: `${pair.min.toFixed(1)}:1`,
          status: 'FAIL',
        });
        continue;
      }

      const fgRgb = parseHexColor(fgRaw);
      const bgRgb = parseHexColor(bgRaw);

      if (!fgRgb || !bgRgb) {
        hasFailures = true;
        rows.push({
          theme: themeName,
          pair: `${pair.fg} / ${pair.bg}`,
          fg: fgRaw,
          bg: bgRaw,
          ratio: 'INVALID',
          min: `${pair.min.toFixed(1)}:1`,
          status: 'FAIL',
        });
        continue;
      }

      const ratio = contrastRatio(fgRgb, bgRgb);
      const pass = ratio >= pair.min;
      if (!pass) {
        hasFailures = true;
      }

      rows.push({
        theme: themeName,
        pair: `${pair.fg} / ${pair.bg}`,
        fg: fgRaw.toUpperCase(),
        bg: bgRaw.toUpperCase(),
        ratio: `${ratio.toFixed(2)}:1`,
        min: `${pair.min.toFixed(1)}:1`,
        status: pass ? 'PASS' : 'FAIL',
      });
    }
  }

  // Print formatted WCAG contrast table
  console.log('\nAiolus WCAG 2.2 AA Contrast Check (apps/web/src/styles/tokens.css)');
  console.log('='.repeat(94));
  console.log(
    `${pad('Theme', 7)} | ${pad('Token Pair', 34)} | ${pad('FG', 9)} | ${pad('BG', 9)} | ${pad('Ratio', 8)} | ${pad('Min', 6)} | Status`,
  );
  console.log('-'.repeat(94));

  for (const row of rows) {
    console.log(
      `${pad(row.theme, 7)} | ${pad(row.pair, 34)} | ${pad(row.fg, 9)} | ${pad(row.bg, 9)} | ${pad(row.ratio, 8)} | ${pad(row.min, 6)} | ${row.status}`,
    );
  }
  console.log('='.repeat(94));

  const passedPairs = rows.filter((r) => r.status === 'PASS').length;
  console.log(`Contrast pairs passed: ${passedPairs}/${rows.length}`);

  // Scan component stylesheets for hard-coded colors
  const { scannedCount, violations } = scanComponentCssForHardcodedColors(COMPONENTS_DIR);
  console.log(
    `\nComponent CSS hard-coded color scan (${scannedCount} files in apps/web/src/components):`,
  );

  if (violations.length > 0) {
    hasFailures = true;
    for (const v of violations) {
      console.error(
        `  [FAIL] ${v.file}:${v.line} -> hard-coded color (${v.matches.join(', ')}): ${v.snippet}`,
      );
    }
  } else {
    console.log('  [PASS] Zero hard-coded hex/rgb/hsl colors found outside tokens.css.');
  }

  if (hasFailures) {
    console.error('\n[FAIL] Contrast or design-token check failed.\n');
    process.exit(1);
  }

  console.log('\n[PASS] All WCAG 2.2 AA contrast & design-token checks passed.\n');
  process.exit(0);
}

main();
