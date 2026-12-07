#!/usr/bin/env python3
"""
calibrate.py — Measure stylometric baselines from an .epub or folder of .md/.txt prose
and optionally write novel/bible/voice-profile.json.

Usage:
  python scripts/calibrate.py "C:\\path\\to\\novel.epub"
  python scripts/calibrate.py "C:\\path\\to\\novel.epub" --write novel/bible/voice-profile.json
  python scripts/calibrate.py novel/chapters/ --write novel/bible/voice-profile.json
"""

import argparse
import html
import json
import os
import re
import statistics
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

NON_ADVERB_LY = {
    'only', 'really', 'early', 'family', 'likely', 'unlikely', 'friendly', 'lonely',
    'lovely', 'daily', 'weekly', 'monthly', 'yearly', 'hourly', 'nightly', 'reply',
    'apply', 'supply', 'rely', 'fly', 'sly', 'holy', 'ugly', 'oily', 'belly', 'rally',
    'ally', 'bully', 'jolly', 'tally', 'chilly', 'silly', 'elderly', 'deadly', 'costly',
    'ghostly', 'ghastly', 'manly', 'orderly', 'worldly', 'timely', 'untimely',
    'neighbourly', 'neighborly', 'bodily', 'already', 'italy', 'july', 'lily', 'emily',
    'billy', 'molly', 'sally', 'kelly', 'holly', 'polly', 'monopoly', 'assembly',
    'butterfly', 'firefly', 'anomaly', 'homily', 'bristly', 'burly', 'curly', 'surly',
}

STRAIGHT_SINGLE_QUOTE_RE = re.compile(
    r"(?<![A-Za-z])'(?:[^'\n]|(?<=[A-Za-z])'(?=[A-Za-z]))*'(?![A-Za-z])"
)


def strip_dialogue(text: str) -> str:
    """Remove quoted speech spans to match prose-check.mjs narration metrics."""
    out = re.sub(r'“[^”]*”', ' ', text)
    out = re.sub(r'"[^"]*"', ' ', out)
    out = re.sub(r'‘[\s\S]*?’(?![A-Za-z])', ' ', out)
    out = STRAIGHT_SINGLE_QUOTE_RE.sub(' ', out)
    out = re.sub(r'[‘“][^’”]*$', ' ', out)
    return out


# Words and sentences are counted exactly as prose-check.mjs counts them, so the targets written here are the
# ones the checker measures against.
WORD_RE = re.compile(r"[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)?")
ABBREV_RE = re.compile(r'\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|Lt|Sgt|Capt|Gen|Col|Prof|No|vs)\.')
AMPM_RE = re.compile(r'\b([ap])\.m\.', re.I)


def count_words(text: str) -> int:
    return len(WORD_RE.findall(text))


def split_sentences(paragraph: str):
    """prose-check.mjs splitSentences: abbreviations kept, split after . ! ? and a closing quote."""
    protected = AMPM_RE.sub(r'\1<DOT>m<DOT>', ABBREV_RE.sub(r'\1<DOT>', paragraph))
    parts = re.split(r'(?<=[.!?])["”’\']?\s+', protected)
    return [s.replace('<DOT>', '.').strip() for s in parts if re.search(r'\w', s)]


def load_epub_chapters(epub_path: Path):
    chapters = []
    with zipfile.ZipFile(epub_path) as z:
        opf_name = next((n for n in z.namelist() if n.endswith('.opf')), None)
        if not opf_name:
            raise ValueError('No .opf manifest found in epub')
        opf_dir = os.path.dirname(opf_name)
        root = ET.fromstring(z.read(opf_name).decode('utf-8', errors='replace'))
        ns = {'opf': 'http://www.idpf.org/2007/opf'}
        manifest = {
            item.attrib['id']: os.path.normpath(os.path.join(opf_dir, item.attrib['href'])).replace('\\', '/')
            for item in root.findall('.//opf:manifest/opf:item', ns)
        }
        spine = [
            manifest[ref.attrib['idref']]
            for ref in root.findall('.//opf:spine/opf:itemref', ns)
            if ref.attrib['idref'] in manifest
        ]
        for href in spine:
            if not (href.endswith('.xhtml') or href.endswith('.html')):
                continue
            if href not in z.namelist():
                continue
            raw = z.read(href).decode('utf-8', errors='replace')
            body = re.search(r'<body[^>]*>(.*?)</body>', raw, re.S | re.I)
            b = body.group(1) if body else raw
            paras = [
                re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', p))).strip()
                for p in re.findall(r'<p[^>]*>(.*?)</p>', b, re.S | re.I)
            ]
            paras = [p for p in paras if p]
            wc = sum(count_words(p) for p in paras)
            if wc >= 400:
                chapters.append(paras)
    return chapters


def load_text_chapters(target: Path):
    files = [target] if target.is_file() else sorted(
        p for p in target.rglob('*') if p.suffix.lower() in ('.md', '.txt') and not p.name.startswith('_')
    )
    chapters = []
    for f in files:
        raw = f.read_text(encoding='utf-8', errors='replace')
        # strip YAML frontmatter
        raw = re.sub(r'^---\s*\n.*?\n---\s*\n', '', raw, flags=re.S)
        paras = []
        for block in re.split(r'\n\s*\n', raw):
            block = block.strip()
            if not block or block.startswith('#') or re.match(r'^(?:[-*_]\s*){3,}$', block):
                continue
            paras.append(re.sub(r'\s+', ' ', block))
        wc = sum(count_words(p) for p in paras)
        if wc >= 100:
            chapters.append(paras)
    return chapters


def analyze(chapters, source_label: str):
    if not chapters:
        raise ValueError('No prose chapters found to calibrate from.')
    chapter_wcs = [sum(count_words(p) for p in ch) for ch in chapters]
    all_paras = [p for ch in chapters for p in ch]
    all_text = '\n'.join(all_paras)
    total_words = count_words(all_text)
    per1k = 1000 / max(total_words, 1)

    narr_text = '\n'.join(strip_dialogue(p) for p in all_paras)
    narr_words = WORD_RE.findall(narr_text)
    narr_per1k = 1000 / max(len(narr_words), 1)

    para_sents = [split_sentences(p) for p in all_paras]
    sent_lens = [count_words(s) for sents in para_sents for s in sents]
    para_lens = [count_words(p) for p in all_paras]
    single_pct = 100 * sum(1 for sents in para_sents if len(sents) <= 1) / len(all_paras)

    sq_dial = sum(1 for p in all_paras if '‘' in p or STRAIGHT_SINGLE_QUOTE_RE.search(p))
    dq_dial = sum(1 for p in all_paras if '"' in p or '“' in p)
    quote_style = 'single' if sq_dial > dq_dial else 'double'
    dial_pct = 100 * max(sq_dial, dq_dial) / len(all_paras)

    uk = len(re.findall(r'\b(?:realis|organis|recognis|colour|favour|centre|neighbour|defence)\w*', narr_text, re.I))
    us = len(re.findall(r'\b(?:realiz|organiz|recogniz|color|favor|center|neighbor|defense)\w*', narr_text, re.I))
    locale = 'UK' if uk >= us else 'US'

    em_dashes = len(re.findall(r'—|--', all_text)) * per1k
    # Count clause en-dashes (" – "), matching prose-check.mjs
    en_dashes = len(re.findall(r'\s–\s', all_text)) * per1k
    semis = all_text.count(';') * per1k
    ellipses = len(re.findall(r'…|\.\.\.', all_text)) * per1k
    exclams = all_text.count('!') * per1k

    # Count -ly adverbs in narration only, matching prose-check.mjs
    ly_count = sum(
        1 for w in narr_words
        if len(w) >= 7 and w.lower().endswith('ly') and w.lower() not in NON_ADVERB_LY
    )
    ly_rate = ly_count * narr_per1k

    sent_med = round(statistics.median(sent_lens), 1)
    sent_mean = round(statistics.mean(sent_lens), 1)
    short_pct = round(100 * sum(1 for l in sent_lens if l <= 6) / len(sent_lens), 1)
    long_pct = round(100 * sum(1 for l in sent_lens if l >= 25) / len(sent_lens), 1)
    para_med = round(statistics.median(para_lens), 1)
    ch_med = int(statistics.median(chapter_wcs))

    return {
        'source': f'{source_label} ({len(chapters)} chapters/scenes, {total_words:,} words)',
        'locale': locale,
        'dialogueQuotes': quote_style,
        'sceneWords': {
            'min': max(400, int(ch_med * 0.55)),
            'target': ch_med,
            'max': max(1500, int(ch_med * 1.6)),
        },
        'sentenceWords': {
            'baselineMedian': sent_med,
            'baselineMean': sent_mean,
            'shortPctTarget': [max(8, int(short_pct - 8)), min(50, int(short_pct + 12))],
            'longPctTarget': [max(3, int(long_pct - 6)), min(30, int(long_pct + 8))],
            'flatRunLimit': 5,
        },
        'paragraphWords': {
            'baselineMedian': para_med,
            'maxMedian': max(35, int(para_med * 2.2)),
            'singleSentencePctBaseline': round(single_pct, 1),
            # p99.5 of the source's own paragraphs, so only true outliers get flagged
            'wallThreshold': max(95, sorted(para_lens)[int(len(para_lens) * 0.995)]),
        },
        'echoMinCount': 4,
        'per1kLimits': {
            'exclamations': 0.0 if exclams < 0.15 else round(exclams * 2.0, 1),
            'emDashes': round(max(1.5, em_dashes * 2.5), 1),
            'totalDashes': round(max(3.0, (em_dashes + en_dashes) * 2.5), 1),
            'semicolons': round(max(1.5, semis * 2.5), 1),
            'ellipses': round(max(2.5, ellipses * 2.5), 1),
            'lyAdverbs': round(max(7.5, ly_rate * 1.65), 1),
            'filterWords': 4.5,
            'participialOpeners': 3.0,
            'antithesis': 2.0,
            'weakDialogueTags': 1.5,
            'italicThoughtSpans': 0.5,
        },
        'baselines': {
            'exclamationsPer1k': round(exclams, 2),
            'emDashesPer1k': round(em_dashes, 2),
            'enDashesPer1k': round(en_dashes, 2),
            'semicolonsPer1k': round(semis, 2),
            'ellipsesPer1k': round(ellipses, 2),
            'lyAdverbsPer1k': round(ly_rate, 2),
            'dialogueParaPct': round(dial_pct, 1),
        },
        'allowNames': [],
    }


def main():
    ap = argparse.ArgumentParser(description='Calibrate voice-profile.json from an epub or prose folder.')
    ap.add_argument('source', help='Path to .epub file, .md/.txt file, or directory of drafts')
    ap.add_argument('--write', help='Optional path to write voice-profile.json')
    args = ap.parse_args()

    src = Path(args.source)
    if not src.exists():
        raise SystemExit(f'Source not found: {src}')

    chapters = load_epub_chapters(src) if src.suffix.lower() == '.epub' else load_text_chapters(src)
    profile = analyze(chapters, src.name)
    out = json.dumps(profile, indent=2)

    if args.write:
        Path(args.write).write_text(out + '\n', encoding='utf-8')
        print(f'Wrote calibrated profile to {args.write}')
    else:
        print(out)


if __name__ == '__main__':
    main()
