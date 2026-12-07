#!/usr/bin/env node
/**
 * prose-check.mjs — Zero-dependency prose & voice-drift checker.
 * Calibrated against novel/bible/voice-profile.json and respects ALLOW: rules in novel/bible/taste.md.
 *
 * Usage:
 *   node scripts/prose-check.mjs <file1.md> [file2.md ...] [--profile path.json] [--taste path.md] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PROFILE = {
  source: 'default (No Good Deed baseline)',
  locale: 'UK',
  dialogueQuotes: 'single',
  sceneWords: { min: 600, target: 1130, max: 1800 },
  sentenceWords: {
    baselineMedian: 11.0,
    baselineMean: 13.5,
    shortPctTarget: [18, 38],
    longPctTarget: [6, 20],
    flatRunLimit: 5,
  },
  paragraphWords: {
    baselineMedian: 18.0,
    maxMedian: 42,
    singleSentencePctBaseline: 54.1,
    wallThreshold: 150,
  },
  echoMinCount: 4,
  per1kLimits: {
    exclamations: 0.0,
    emDashes: 1.5,
    totalDashes: 3.0,
    semicolons: 1.5,
    ellipses: 2.5,
    lyAdverbs: 8.5,
    filterWords: 4.5,
    participialOpeners: 3.0,
    antithesis: 2.0,
    weakDialogueTags: 1.5,
    italicThoughtSpans: 0.5,
  },
  allowNames: [],
};

// Hard AI clichés & stock gestures (always FIX unless allowed in taste.md)
const CLICHE_PATTERNS = [
  [/\bbreath (?:he|she|they|i) didn['’]t know\b/gi, 'stock cliché'],
  [/\blet out a breath (?:he|she|they|i)\b/gi, 'stock cliché'],
  [/\b(?:a )?(?:cold |icy )?shiver (?:ran|run|went|traveled|travelled) down\b/gi, 'stock gesture'],
  [/\bsent a (?:cold |icy )?shiver\b/gi, 'stock gesture'],
  [/\bblood ran cold\b/gi, 'stock cliché'],
  [/\b(?:heart|pulse) (?:hammered|pounded|thrummed|thundered|raced) (?:against|in) (?:his|her|their|my)\b/gi, 'stock gesture'],
  [/\bknuckles (?:turned|turning|went) white\b/gi, 'stock gesture'],
  [/\b(?:his|her|their) jaw (?:clenched|tightened)\b/gi, 'stock gesture'],
  [/\bclenched (?:his|her|their) jaw\b/gi, 'stock gesture'],
  [/\ba muscle (?:ticked|feathered|jumped) in (?:his|her|their) jaw\b/gi, 'stock gesture'],
  [/\beyes (?:widened|narrowed|darkened|hardened|softened) (?:slightly|imperceptibly|a fraction)\b/gi, 'stock gesture'],
  [/\bgaze (?:flicked|darted|lingered)\b/gi, 'stock gesture'],
  [/\b(?:silence|quiet) (?:stretched|hung|settled|fell) (?:heavy|thick|between)\b/gi, 'AI cliché'],
  [/\b(?:hung|lingered) heavy in the air\b/gi, 'AI cliché'],
  [/\bsomething unspoken\b/gi, 'explained subtext'],
  [/\b(?:predatory|lethal|feline) grace\b/gi, 'AI cliché'],
  [/\b(?:symphony|tapestry|kaleidoscope) of\b/gi, 'AI cliché'],
  [/\btestament to\b/gi, 'AI cliché'],
  [/\bcat-and-mouse\b/gi, 'cliché'],
  [/\bfor a (?:long |brief )?beat\b/gi, 'AI cadence'],
  [/\ba beat passed\b/gi, 'AI cadence'],
  [/\bwithout missing a beat\b/gi, 'cliché'],
  [/\b(?:barely|little more than) a whisper\b/gi, 'cliché'],
  [/\b(?:pierced|shattered|cut through) the silence\b/gi, 'AI cliché'],
  [/\b(?:mind|thoughts) raced\b/gi, 'stock cliché'],
  [/\badrenaline (?:surged|spiked|flooded|coursed)\b/gi, 'told physiology'],
  [/\b(?:cold|deadly|surgical|clinical|ruthless) precision\b/gi, 'AI cliché'],
  [/\bthe weight of (?:the|his|her|their|what) \w+/gi, 'abstract filler'],
  [/\bcouldn['’]t shake the feeling\b/gi, 'told emotion'],
];

// Stated emotions in narration (always FIX unless allowed in taste.md)
const STATED_EMOTION_PATTERNS = [
  [/\b(?:felt|feeling) a (?:sudden |sharp |cold |hot |fresh )?(?:surge|wave|pang|stab|flash|spike|rush|jolt|flicker|twinge) of\b/gi, 'stated emotion'],
  [/\ba (?:sudden |sharp |cold |hot |fresh )?(?:surge|wave|pang|stab|flash|spike|rush|jolt) of (?:anger|fear|dread|panic|relief|guilt|fury|rage|nausea|anxiety|terror|shame|regret)\b/gi, 'stated emotion'],
  [/\bfelt (?:angry|afraid|scared|nervous|anxious|relieved|guilty|furious|terrified|uneasy|worried|tense|desperate|helpless)\b/gi, 'stated emotion'],
];

// Filter words in narration (rate-checked)
const FILTER_PATTERN = /\b(felt|noticed|realized|realised|seemed|appeared to|began to|started to|decided to|managed to|could see|could hear|could feel)\b/gi;

// Weak/melodramatic dialogue tags (rate-checked)
const WEAK_TAG_PATTERN = /\b(whispered|murmured|muttered|hissed|growled|purred|sneered|barked|snarled|chuckled|sighed|breathed|spat|rasped|groaned|snorted|scoffed|retorted|quipped|mused|intoned|exclaimed)\b/gi;

// Antithesis / "not X, it was Y" LLM crutch (rate-checked)
const ANTITHESIS_PATTERN = /\b(?:wasn['’]t|weren['’]t|isn['’]t|aren['’]t|not)\s+[^.!?\n]{2,45}(?:,|—|–|\.)\s*(?:it was|they were|he was|she was|but rather|but instead)\b/gi;

// Participial sentence openers ("Turning, he...", "Gripping the wheel, she...")
const PARTICIPIAL_OPENER = /^([A-Z][a-z]{2,}ing)\b[^.!?\n]{0,38},/;

// Nouns, pronouns, and prepositions ending in -ing that are not participial openers
const NON_PARTICIPLE_ING = new Set([
  'morning', 'evening', 'nothing', 'something', 'anything', 'everything', 'during',
  'according', 'following', 'including', 'regarding', 'concerning', 'ceiling',
  'building', 'meeting', 'wedding', 'beginning', 'ending', 'warning', 'training',
  'lighting', 'clothing', 'spring', 'string', 'ring', 'king', 'wing', 'thing',
  'bring', 'sing', 'swing', 'sting', 'cling', 'fling', 'sling', 'wring', 'being',
  'feeling', 'meaning', 'timing', 'pricing', 'funding', 'parking', 'housing',
]);

// UK vs US spelling markers for locale-drift detection
const UK_SPELLING_RE = /\b(?:realis(?:e|ed|es|ing)|organis(?:e|ed|es|ing)|recognis(?:e|ed|es|ing)|colour(?:s|ed)?|favour(?:s|ed|ite)?|centre(?:s|d)?|neighbour(?:s|ing|hood)?|defence|travell(?:ed|ing)|grey)\b/gi;
const US_SPELLING_RE = /\b(?:realiz(?:e|ed|es|ing)|organiz(?:e|ed|es|ing)|recogniz(?:e|ed|es|ing)|color(?:s|ed)?|favor(?:s|ed|ite)?|center(?:s|ed)?|neighbor(?:s|ing|hood)?|defense|travel(?:ed|ing)|gray)\b/gi;

const NON_ADVERB_LY = new Set([
  'only', 'really', 'early', 'family', 'likely', 'unlikely', 'friendly', 'lonely',
  'lovely', 'daily', 'weekly', 'monthly', 'yearly', 'hourly', 'nightly', 'reply',
  'apply', 'supply', 'rely', 'fly', 'sly', 'holy', 'ugly', 'oily', 'belly', 'rally',
  'ally', 'bully', 'jolly', 'tally', 'chilly', 'silly', 'elderly', 'deadly', 'costly',
  'ghostly', 'ghastly', 'manly', 'orderly', 'worldly', 'timely', 'untimely',
  'neighbourly', 'neighborly', 'bodily', 'already', 'italy', 'july', 'lily', 'emily',
  'billy', 'molly', 'sally', 'kelly', 'holly', 'polly', 'monopoly', 'assembly',
  'butterfly', 'firefly', 'anomaly', 'homily', 'bristly', 'burly', 'curly', 'surly',
]);

const ECHO_STOPWORDS = new Set([
  'because', 'through', 'between', 'without', 'against', 'another', 'nothing',
  'something', 'someone', 'everyone', 'himself', 'herself', 'themselves', 'already',
  'however', 'although', 'whether', 'towards', 'forward', 'further', 'minutes',
  'seconds', 'instead', 'thought', 'started', 'reached', 'stopped', 'dropped',
  'stepped', 'watched', 'checked', 'entered', 'waiting', 'standing', 'sitting',
  'looking', 'holding', 'keeping', 'getting', 'putting', 'leaving', 'running',
  'walking', 'driving', 'talking', 'wearing', 'working', 'opening', 'closing',
  'turning', 'pulling', 'pushing', 'shoulder', 'shoulders', 'kitchen', 'bedroom',
  'hallway', 'window', 'windows', 'morning', 'evening', 'outside', 'inside',
  'perhaps', 'probably', 'actually', 'usually', 'exactly', 'quickly', 'slowly',
]);

// Straight single-quoted speech (preserving internal contractions like 'Don't move')
const STRAIGHT_SINGLE_QUOTE_RE = /(?<![A-Za-z])'(?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z]))*'(?![A-Za-z])/g;

function scriptDir() {
  return path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
}

function loadProfile(profilePath) {
  const candidates = profilePath
    ? [profilePath]
    : [
        path.resolve(process.cwd(), 'novel/bible/voice-profile.json'),
        path.resolve(scriptDir(), '../novel/bible/voice-profile.json'),
      ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
        return deepMerge(DEFAULT_PROFILE, parsed);
      } catch {
        // fall through
      }
    }
  }
  return DEFAULT_PROFILE;
}

function loadTasteAllows(tastePath, profilePath) {
  const candidates = [];
  if (tastePath) {
    candidates.push(tastePath);
  } else {
    if (profilePath) {
      candidates.push(path.resolve(path.dirname(profilePath), 'taste.md'));
    }
    candidates.push(
      path.resolve(process.cwd(), 'novel/bible/taste.md'),
      path.resolve(scriptDir(), '../novel/bible/taste.md')
    );
  }
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const raw = fs.readFileSync(p, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
      const allows = [];
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*[-*]\s*ALLOW\s*:\s*(.+)$/i);
        if (!m) continue;
        const body = m[1].trim();
        // Extract quoted phrases first (e.g. ALLOW: "gaze locked" — reason)
        const quoted = [...body.matchAll(/["“‘']([^"”’']{2,})["”’']/g)].map((q) => q[1].trim().toLowerCase());
        if (quoted.length) {
          allows.push(...quoted);
        } else {
          // Fallback: take text before em-dash / double-hyphen commentary
          const bare = body.split(/\s+(?:—|--|–)\s+/)[0].trim().toLowerCase();
          if (bare.length >= 2) allows.push(bare);
        }
      }
      return allows;
    } catch {
      // fall through
    }
  }
  return [];
}

function isAllowed(text, allowPhrases) {
  if (!allowPhrases.length) return false;
  const lower = text.toLowerCase();
  return allowPhrases.some((phrase) => lower.includes(phrase));
}

function deepMerge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function stripDialogue(text) {
  // Remove quoted speech spans: “...”, "...", UK single smart quotes ‘...’, and straight single quotes '...'
  return text
    .replace(/“[^”]*”/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    // UK single quotes: a ’ followed by a letter is an apostrophe (shouldn’t), not a close
    .replace(/‘[\s\S]*?’(?![A-Za-z])/g, ' ')
    .replace(STRAIGHT_SINGLE_QUOTE_RE, ' ')
    // Unclosed opener = speech that runs on into the next paragraph
    .replace(/[‘“][^’”]*$/, ' ');
}

function hasSingleDialogue(text) {
  STRAIGHT_SINGLE_QUOTE_RE.lastIndex = 0;
  return /‘/.test(text) || STRAIGHT_SINGLE_QUOTE_RE.test(text);
}

function hasDoubleDialogue(text) {
  return /[“"]/.test(text);
}

function hasDialogue(text) {
  return hasDoubleDialogue(text) || hasSingleDialogue(text);
}

function extractParagraphs(rawText) {
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  // Skip YAML frontmatter
  if (lines[0]?.trim() === '---') {
    i = 1;
    while (i < lines.length && lines[i].trim() !== '---') i++;
    i++;
  }
  const paragraphs = [];
  let buf = [];
  let startLine = null;
  const flush = () => {
    if (buf.length) {
      const text = buf.join(' ').replace(/\s+/g, ' ').trim();
      if (text) paragraphs.push({ line: startLine, text });
      buf = [];
      startLine = null;
    }
  };
  for (; i < lines.length; i++) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // Skip markdown headings, horizontal rules, HTML comments
    if (/^#{1,6}\s/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed) || /^<!--.*-->$/.test(trimmed)) {
      flush();
      continue;
    }
    if (startLine === null) startLine = lineNo;
    buf.push(trimmed);
  }
  flush();
  return paragraphs;
}

function splitSentences(text) {
  // Protect common abbreviations (Mr., Mrs., Dr., p.m., a.m., St., etc.)
  const protectedText = text
    .replace(/\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|Lt|Sgt|Capt|Gen|Col|Prof|No|vs)\./g, '$1<DOT>')
    .replace(/\b([ap])\.m\./gi, '$1<DOT>m<DOT>');
  return protectedText
    .split(/(?<=[.!?])["”’']?\s+/)
    .map((s) => s.replace(/<DOT>/g, '.').trim())
    .filter((s) => /\w/.test(s));
}

function countWords(text) {
  const m = text.match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)?/g);
  return m ? m.length : 0;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function snippet(text, maxLen = 78) {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= maxLen ? t : t.slice(0, maxLen - 1) + '…';
}

function analyzeFile(filePath, profile, allowPhrases = []) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const paragraphs = extractParagraphs(raw);
  const fix = [];
  const watch = [];

  const fullText = paragraphs.map((p) => p.text).join('\n');
  const totalWords = countWords(fullText);
  const per1k = totalWords > 0 ? 1000 / totalWords : 0;

  if (totalWords === 0) {
    return { file: filePath, words: 0, fix: [{ line: 1, kind: 'empty', detail: 'No prose paragraphs found.' }], watch: [], stats: {} };
  }

  // Track metrics
  const allSentLens = [];
  const paraLens = [];
  let singleSentParas = 0;
  let dialogueParas = 0;
  let singleQuoteParas = 0;
  let doubleQuoteParas = 0;
  let narrWords = 0;

  let emDashes = 0;
  let enDashes = 0;
  let semicolons = 0;
  let ellipses = 0;
  let exclamNarr = [];
  let exclamDial = [];
  let italicSpans = [];
  const localeDriftHits = [];

  const filterHits = [];
  const weakTagHits = [];
  const lyHits = [];
  const antithesisHits = [];
  const participialHits = [];
  const narrSentenceMeta = []; // { line, firstWord, words, text }

  const allowLower = new Set([
    ...(profile.allowNames || []).map((n) => n.toLowerCase()),
    ...allowPhrases,
  ]);

  for (const p of paragraphs) {
    const pWords = countWords(p.text);
    paraLens.push(pWords);
    const hasSingle = hasSingleDialogue(p.text);
    const hasDouble = hasDoubleDialogue(p.text);
    const isDial = hasSingle || hasDouble;
    if (isDial) dialogueParas++;
    if (hasSingle) singleQuoteParas++;
    if (hasDouble) doubleQuoteParas++;

    const sents = splitSentences(p.text);
    if (sents.length <= 1) singleSentParas++;
    for (const s of sents) {
      allSentLens.push(countWords(s));
    }

    const narr = stripDialogue(p.text);
    narrWords += countWords(narr);

    // Wall of text
    if (pWords > profile.paragraphWords.wallThreshold) {
      watch.push({ line: p.line, kind: 'wall-paragraph', detail: `${pWords}w paragraph (threshold ${profile.paragraphWords.wallThreshold}w): "${snippet(p.text, 55)}"` });
    }

    // Punctuation (count clause en-dashes " – ", not compound words like Polish–American)
    emDashes += (p.text.match(/—|--/g) || []).length;
    enDashes += (p.text.match(/\s–\s/g) || []).length;
    semicolons += (p.text.match(/;/g) || []).length;
    ellipses += (p.text.match(/…|\.\.\./g) || []).length;

    if (/!/.test(narr)) exclamNarr.push({ line: p.line, text: snippet(p.text) });
    else if (/!/.test(p.text)) exclamDial.push({ line: p.line, text: snippet(p.text) });

    // Locale spelling drift (narration only)
    if (profile.locale === 'UK' || profile.locale === 'US') {
      const wrongRx = profile.locale === 'UK' ? US_SPELLING_RE : UK_SPELLING_RE;
      wrongRx.lastIndex = 0;
      let lm;
      while ((lm = wrongRx.exec(narr)) !== null) {
        if (!isAllowed(lm[0], allowPhrases)) {
          localeDriftHits.push({ line: p.line, word: lm[0] });
        }
      }
    }

    // Italic thought spans (*...* of 4+ words)
    for (const m of p.text.matchAll(/(?<!\*)\*([^*\n]+)\*(?!\*)/g)) {
      if (countWords(m[1]) >= 4 && !isAllowed(m[0], allowPhrases)) {
        italicSpans.push({ line: p.line, match: snippet(m[0], 60) });
      }
    }

    // Hard clichés (checked across full paragraph)
    for (const [rx, label] of CLICHE_PATTERNS) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(p.text)) !== null) {
        if (isAllowed(m[0], allowPhrases)) continue;
        fix.push({ line: p.line, kind: label, detail: `"${m[0]}" — ${snippet(p.text, 65)}` });
      }
    }

    // Stated emotions (narration only)
    for (const [rx, label] of STATED_EMOTION_PATTERNS) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(narr)) !== null) {
        if (isAllowed(m[0], allowPhrases)) continue;
        fix.push({ line: p.line, kind: label, detail: `"${m[0]}" — ${snippet(p.text, 65)}` });
      }
    }

    // Filter words (narration only)
    FILTER_PATTERN.lastIndex = 0;
    let fm;
    while ((fm = FILTER_PATTERN.exec(narr)) !== null) {
      filterHits.push({ line: p.line, word: fm[0].toLowerCase(), text: snippet(p.text, 60) });
    }

    // Weak dialogue tags (narration only)
    WEAK_TAG_PATTERN.lastIndex = 0;
    let wm;
    while ((wm = WEAK_TAG_PATTERN.exec(narr)) !== null) {
      weakTagHits.push({ line: p.line, word: wm[0].toLowerCase(), text: snippet(p.text, 60) });
    }

    // Antithesis (narration only)
    ANTITHESIS_PATTERN.lastIndex = 0;
    let am;
    while ((am = ANTITHESIS_PATTERN.exec(narr)) !== null) {
      antithesisHits.push({ line: p.line, match: snippet(am[0], 65) });
    }

    // -ly adverbs (narration only)
    for (const m of narr.matchAll(/\b([A-Za-z]{5,}ly)\b/g)) {
      const w = m[1].toLowerCase();
      if (!NON_ADVERB_LY.has(w)) {
        lyHits.push({ line: p.line, word: w });
      }
    }

    // Participial openers on narrative sentences (even inside mixed dialogue paragraphs)
    for (const ns of splitSentences(narr)) {
      const cleaned = ns.replace(/^[*_‘“"'(\s]+/, '');
      const pm = cleaned.match(PARTICIPIAL_OPENER);
      if (pm && !NON_PARTICIPLE_ING.has(pm[1].toLowerCase())) {
        participialHits.push({ line: p.line, text: snippet(cleaned, 65) });
      }
    }

    // Narrative sentence rhythm & openers
    if (!isDial) {
      for (const s of sents) {
        const cleaned = s.replace(/^[*_‘“"'(\s]+/, '');
        const firstWord = (cleaned.match(/^([A-Za-z]+)/) || [])[1]?.toLowerCase() || '';
        const wc = countWords(s);
        narrSentenceMeta.push({ line: p.line, firstWord, words: wc, text: s });
      }
    }
  }

  // Exclamations (respect calibrated per1kLimits.exclamations)
  const exclamLimit = profile.per1kLimits.exclamations ?? 0;
  const totalExclams = exclamNarr.length + exclamDial.length;
  if (exclamLimit === 0) {
    for (const hit of exclamNarr) {
      if (!isAllowed('exclamation', allowPhrases)) {
        fix.push({ line: hit.line, kind: 'exclamation', detail: `Exclamation in narration (baseline 0.0/1k): "${hit.text}"` });
      }
    }
    for (const hit of exclamDial.slice(0, 5)) {
      watch.push({ line: hit.line, kind: 'exclamation-dialogue', detail: `Exclamation in dialogue (baseline 0.0/1k): "${hit.text}"` });
    }
  } else if (totalExclams * per1k > exclamLimit) {
    watch.push({
      line: (exclamNarr[0] || exclamDial[0]).line,
      kind: 'exclamation-density',
      detail: `${totalExclams} exclamations (${(totalExclams * per1k).toFixed(1)}/1k; limit ${exclamLimit}/1k)`,
    });
  }

  // Dialogue quote style consistency
  if (profile.dialogueQuotes === 'single' && doubleQuoteParas >= 2) {
    watch.push({ line: 0, kind: 'quote-style', detail: `${doubleQuoteParas} paragraphs use double quotes (profile expects single quotes)` });
  } else if (profile.dialogueQuotes === 'double' && singleQuoteParas >= 2) {
    watch.push({ line: 0, kind: 'quote-style', detail: `${singleQuoteParas} paragraphs use single quotes (profile expects double quotes)` });
  }

  // Locale spelling drift
  if (localeDriftHits.length >= 2) {
    const sample = localeDriftHits.slice(0, 6).map((h) => `L${h.line}(${h.word})`).join(', ');
    watch.push({
      line: localeDriftHits[0].line,
      kind: 'locale-drift',
      detail: `${localeDriftHits.length} non-${profile.locale} spellings: ${sample}`,
    });
  }

  // Italic thought spans
  if (italicSpans.length * per1k > profile.per1kLimits.italicThoughtSpans) {
    for (const hit of italicSpans) {
      fix.push({ line: hit.line, kind: 'italic-thought', detail: `Italicised span (use free indirect discourse): ${hit.match}` });
    }
  }

  // Punctuation budgets
  const emRate = emDashes * per1k;
  const totalDashRate = (emDashes + enDashes) * per1k;
  const semiRate = semicolons * per1k;
  const ellipRate = ellipses * per1k;

  if (emRate > profile.per1kLimits.emDashes) {
    watch.push({ line: 0, kind: 'em-dash-density', detail: `${emDashes} em-dashes (${emRate.toFixed(1)}/1k; limit ${profile.per1kLimits.emDashes}/1k)` });
  } else if (totalDashRate > profile.per1kLimits.totalDashes) {
    watch.push({ line: 0, kind: 'dash-density', detail: `${emDashes + enDashes} dashes (${totalDashRate.toFixed(1)}/1k; limit ${profile.per1kLimits.totalDashes}/1k)` });
  }
  if (semiRate > profile.per1kLimits.semicolons) {
    watch.push({ line: 0, kind: 'semicolon-density', detail: `${semicolons} semicolons (${semiRate.toFixed(1)}/1k; limit ${profile.per1kLimits.semicolons}/1k)` });
  }
  if (ellipRate > profile.per1kLimits.ellipses) {
    watch.push({ line: 0, kind: 'ellipsis-density', detail: `${ellipses} ellipses (${ellipRate.toFixed(1)}/1k; limit ${profile.per1kLimits.ellipses}/1k)` });
  }

  // Rate-checked prose habits
  const narrPer1k = narrWords > 0 ? 1000 / narrWords : 0;

  if (filterHits.length * narrPer1k > profile.per1kLimits.filterWords && filterHits.length >= 3) {
    const sample = filterHits.slice(0, 6).map((h) => `L${h.line}(${h.word})`).join(', ');
    watch.push({ line: filterHits[0].line, kind: 'filter-words', detail: `${filterHits.length} filter words (${(filterHits.length * narrPer1k).toFixed(1)}/1k narr; limit ${profile.per1kLimits.filterWords}): ${sample}` });
  }

  if (lyHits.length * narrPer1k > profile.per1kLimits.lyAdverbs && lyHits.length >= 4) {
    const counts = new Map();
    for (const h of lyHits) counts.set(h.word, (counts.get(h.word) || 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([w, c]) => `${w}×${c}`).join(', ');
    watch.push({ line: lyHits[0].line, kind: 'adverb-density', detail: `${lyHits.length} -ly adverbs (${(lyHits.length * narrPer1k).toFixed(1)}/1k narr; limit ${profile.per1kLimits.lyAdverbs}): ${top}` });
  }

  if (weakTagHits.length * per1k > profile.per1kLimits.weakDialogueTags && weakTagHits.length >= 2) {
    const sample = weakTagHits.slice(0, 6).map((h) => `L${h.line}(${h.word})`).join(', ');
    watch.push({ line: weakTagHits[0].line, kind: 'weak-dialogue-tags', detail: `${weakTagHits.length} melodramatic tags (${(weakTagHits.length * per1k).toFixed(1)}/1k; limit ${profile.per1kLimits.weakDialogueTags}): ${sample}` });
  }

  if (antithesisHits.length * per1k > profile.per1kLimits.antithesis && antithesisHits.length >= 2) {
    const sample = antithesisHits.slice(0, 4).map((h) => `L${h.line}: "${h.match}"`).join(' | ');
    watch.push({ line: antithesisHits[0].line, kind: 'antithesis-crutch', detail: `${antithesisHits.length} "not X, it was Y" turns (${(antithesisHits.length * per1k).toFixed(1)}/1k): ${sample}` });
  }

  if (participialHits.length * narrPer1k > profile.per1kLimits.participialOpeners && participialHits.length >= 3) {
    const sample = participialHits.slice(0, 5).map((h) => `L${h.line} "${snippet(h.text, 35)}"`).join(' | ');
    watch.push({ line: participialHits[0].line, kind: 'participial-openers', detail: `${participialHits.length} "-ing, ..." sentence openers (${(participialHits.length * narrPer1k).toFixed(1)}/1k): ${sample}` });
  }

  // Consecutive identical sentence openers (3+ in a row in narration)
  let runStart = 0;
  for (let i = 1; i <= narrSentenceMeta.length; i++) {
    const same = i < narrSentenceMeta.length && narrSentenceMeta[i].firstWord && narrSentenceMeta[i].firstWord === narrSentenceMeta[runStart].firstWord;
    if (!same) {
      const len = i - runStart;
      if (len >= 3) {
        const w = narrSentenceMeta[runStart].firstWord;
        watch.push({ line: narrSentenceMeta[runStart].line, kind: 'repeated-opener', detail: `${len} consecutive narrative sentences start with "${w}" (L${narrSentenceMeta[runStart].line}–L${narrSentenceMeta[i - 1].line})` });
      }
      runStart = i;
    }
  }

  // Flat sentence-length runs (N+ consecutive narrative sentences within a 6-word band, all medium length)
  const flatLimit = profile.sentenceWords.flatRunLimit || 5;
  for (let i = 0; i <= narrSentenceMeta.length - flatLimit; ) {
    const slice = narrSentenceMeta.slice(i, i + flatLimit);
    const lens = slice.map((s) => s.words);
    const span = Math.max(...lens) - Math.min(...lens);
    if (span <= 5 && Math.min(...lens) >= 8 && Math.max(...lens) <= 22) {
      let end = i + flatLimit;
      while (end < narrSentenceMeta.length) {
        const nextLens = [...lens, narrSentenceMeta[end].words];
        if (Math.max(...nextLens) - Math.min(...nextLens) <= 5) {
          lens.push(narrSentenceMeta[end].words);
          end++;
        } else break;
      }
      watch.push({ line: slice[0].line, kind: 'flat-rhythm', detail: `${end - i} consecutive sentences all ${Math.min(...lens)}–${Math.max(...lens)}w (L${slice[0].line}–L${narrSentenceMeta[end - 1].line}) — vary length` });
      i = end;
    } else {
      i++;
    }
  }

  // Close-proximity word echoes (same 7+ letter word in narration, echoMinCount+ times in a 3-paragraph window)
  const reportedEchoes = new Set();
  for (let i = 0; i < paragraphs.length; i++) {
    const win = paragraphs.slice(i, i + 3);
    const counts = new Map();
    for (const p of win) {
      for (const m of stripDialogue(p.text).matchAll(/\b([a-z]{7,})\b/g)) {
        const w = m[1];
        if (ECHO_STOPWORDS.has(w) || allowLower.has(w)) continue;
        counts.set(w, (counts.get(w) || 0) + 1);
      }
    }
    for (const [w, c] of counts.entries()) {
      const key = `${w}@${Math.floor(i / 6)}`;
      if (c >= (profile.echoMinCount || 4) && !reportedEchoes.has(key)) {
        reportedEchoes.add(key);
        watch.push({ line: win[0].line, kind: 'word-echo', detail: `"${w}" repeated ${c}× across L${win[0].line}–L${win[win.length - 1].line}` });
      }
    }
  }

  // Overall stats
  const sentMed = median(allSentLens);
  const sentMean = allSentLens.reduce((a, b) => a + b, 0) / Math.max(allSentLens.length, 1);
  const shortPct = (100 * allSentLens.filter((l) => l <= 6).length) / Math.max(allSentLens.length, 1);
  const longPct = (100 * allSentLens.filter((l) => l >= 25).length) / Math.max(allSentLens.length, 1);
  const paraMed = median(paraLens);
  const singlePct = (100 * singleSentParas) / Math.max(paragraphs.length, 1);
  const dialPct = (100 * dialogueParas) / Math.max(paragraphs.length, 1);

  if (allSentLens.length >= 20) {
    const [shortMin, shortMax] = profile.sentenceWords.shortPctTarget || [];
    const [longMin, longMax] = profile.sentenceWords.longPctTarget || [];
    if (shortMin != null && (shortPct < shortMin || shortPct > shortMax)) {
      watch.push({ line: 0, kind: 'short-sentence-mix', detail: `Short sentences (<=6w) at ${shortPct.toFixed(1)}% (target ${shortMin}–${shortMax}%)` });
    }
    if (longMin != null && (longPct < longMin || longPct > longMax)) {
      watch.push({ line: 0, kind: 'long-sentence-mix', detail: `Long sentences (>=25w) at ${longPct.toFixed(1)}% (target ${longMin}–${longMax}%)` });
    }
  }

  if (paraMed > profile.paragraphWords.maxMedian) {
    watch.push({ line: 0, kind: 'heavy-paragraphs', detail: `Median paragraph is ${paraMed.toFixed(0)}w (target <=${profile.paragraphWords.maxMedian}w, baseline ${profile.paragraphWords.baselineMedian}w)` });
  }
  if (totalWords < profile.sceneWords.min) {
    watch.push({ line: 0, kind: 'short-scene', detail: `${totalWords}w (chapter min ${profile.sceneWords.min}w, target ~${profile.sceneWords.target}w)` });
  } else if (totalWords > profile.sceneWords.max) {
    watch.push({ line: 0, kind: 'long-scene', detail: `${totalWords}w (chapter max ${profile.sceneWords.max}w — consider splitting)` });
  }

  fix.sort((a, b) => a.line - b.line);
  watch.sort((a, b) => a.line - b.line);

  return {
    file: filePath,
    words: totalWords,
    paragraphs: paragraphs.length,
    fix,
    watch,
    stats: {
      sentMedian: Number(sentMed.toFixed(1)),
      sentMean: Number(sentMean.toFixed(1)),
      shortPct: Number(shortPct.toFixed(1)),
      longPct: Number(longPct.toFixed(1)),
      paraMedian: Number(paraMed.toFixed(1)),
      singleSentPct: Number(singlePct.toFixed(1)),
      dialoguePct: Number(dialPct.toFixed(1)),
      lyPer1k: Number((lyHits.length * narrPer1k).toFixed(1)),
      filterPer1k: Number((filterHits.length * narrPer1k).toFixed(1)),
      emDashPer1k: Number(emRate.toFixed(1)),
      exclamations: totalExclams,
    },
  };
}

function printReport(res, profile) {
  const s = res.stats;
  const status = res.fix.length === 0 ? 'PASS' : `FIX (${res.fix.length})`;
  console.log(`\n=== ${res.file} | ${res.words}w | ${status} | ${res.watch.length} watch ===`);
  if (res.words > 0) {
    console.log(
      `Rhythm: sent med ${s.sentMedian}w (base ${profile.sentenceWords.baselineMedian}) | short ${s.shortPct}% | long ${s.longPct}% | para med ${s.paraMedian}w (base ${profile.paragraphWords.baselineMedian}) | 1-sent paras ${s.singleSentPct}% | dial ${s.dialoguePct}%`
    );
    console.log(
      `Style (/1k): -ly ${s.lyPer1k} | filter ${s.filterPer1k} | em-dash ${s.emDashPer1k} | ! ${s.exclamations}`
    );
  }
  if (res.fix.length) {
    console.log('FIX:');
    for (const item of res.fix) {
      const loc = item.line ? `L${item.line}` : 'DOC';
      console.log(`  - [${loc}] (${item.kind}) ${item.detail}`);
    }
  }
  if (res.watch.length) {
    console.log('WATCH:');
    for (const item of res.watch) {
      const loc = item.line ? `L${item.line}` : 'DOC';
      console.log(`  - [${loc}] (${item.kind}) ${item.detail}`);
    }
  }
}

// CLI
const args = process.argv.slice(2);
let jsonMode = false;
let profilePath = null;
let tastePath = null;
const files = [];

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--json') jsonMode = true;
  else if (args[i] === '--profile' && args[i + 1]) { profilePath = args[++i]; }
  else if (args[i] === '--taste' && args[i + 1]) { tastePath = args[++i]; }
  else files.push(args[i]);
}

if (!files.length) {
  console.error('Usage: node scripts/prose-check.mjs <chapter.md> [...] [--profile path.json] [--taste path.md] [--json]');
  process.exit(2);
}

const profile = loadProfile(profilePath);
const allowPhrases = loadTasteAllows(tastePath, profilePath);
const results = files.map((f) => analyzeFile(f, profile, allowPhrases));

if (jsonMode) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) printReport(r, profile);
}

const totalFix = results.reduce((acc, r) => acc + r.fix.length, 0);
process.exit(totalFix > 0 ? 1 : 0);
