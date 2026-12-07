// Injected into gemini.google.com by GeminiWeb (the app's hidden 1px WebView). Each call returns plain JSON.
// Nothing here runs on its own: the app calls __gemini.state(), .prepare(), .send() and .poll().
(() => {
  // The page runs in a WebView that Android never shows, so the browser calls it hidden and stops
  // animation frames. Gemini's menus and replies wait on those; feed them from a timer instead.
  if (!window.__geminiFrames) {
    window.__geminiFrames = true;
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
  }
  if (window.__gemini) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const press = (el) => {
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
    }
  };
  const editor = () => document.querySelector('rich-textarea .ql-editor, div.ql-editor[contenteditable="true"]');
  const menuItems = () => [...document.querySelectorAll('gem-menu-item')];
  const firstLine = (el) => el.innerText.split('\n')[0].trim();
  const closeMenu = async () => {
    for (let i = 0; i < 3 && document.querySelector('gem-menu'); i++) {
      document.querySelector('.cdk-overlay-backdrop')?.click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await sleep(400);
    }
  };
  const openMenu = async () => {
    // The header can still be settling right after the page loads: press again if nothing opens.
    for (let attempt = 0; attempt < 5; attempt++) {
      if (menuItems().length) return true;
      const b = document.querySelector('bard-mode-switcher button');
      if (b) press(b);
      for (let i = 0; i < 15 && !menuItems().length; i++) await sleep(200);
    }
    return menuItems().length > 0;
  };
  /** The model and thinking level the picker shows as checked. */
  const readPicker = async () => {
    if (!(await openMenu())) return null;
    const thinkingHeader = menuItems().find((i) => i.getAttribute('role') === 'menuitem' && /Thinking level/.test(i.innerText));
    if (thinkingHeader && !menuItems().some((i) => /^(Low|Medium|High)$/.test(firstLine(i)))) {
      press(thinkingHeader);
      await sleep(500);
    }
    const checked = menuItems().filter((i) => i.getAttribute('aria-checked') === 'true');
    const model = checked.map((i) => i.innerText.match(/\b(Hydrogen|Neon|Carbon)\b/)?.[1] ?? (firstLine(i) === 'Auto' ? 'Auto' : null)).find(Boolean) ?? null;
    const thinking = checked.map(firstLine).find((t) => /^(Low|Medium|High)$/.test(t)) ?? null;
    return { model, thinking };
  };
  const toMarkdown = (root) => {
    const inline = (n) => [...n.childNodes].map((c) => {
      if (c.nodeType === 3) return c.textContent;
      if (c.nodeType !== 1) return '';
      const t = c.tagName;
      if (t === 'EM' || t === 'I') return `*${inline(c)}*`;
      if (t === 'STRONG' || t === 'B') return `**${inline(c)}**`;
      if (t === 'BR') return '\n';
      return inline(c);
    }).join('');
    const block = (n) => [...n.children].map((c) => {
      const t = c.tagName;
      if (/^H[1-6]$/.test(t)) return `${'#'.repeat(+t[1])} ${inline(c).trim()}`;
      if (t === 'P') return inline(c).trim();
      if (t === 'HR') return '***';
      if (t === 'BLOCKQUOTE') return block(c).split('\n').map((l) => `> ${l}`).join('\n');
      if (t === 'UL' || t === 'OL') return [...c.children].map((li, i) => `${t === 'OL' ? `${i + 1}.` : '-'} ${inline(li).trim()}`).join('\n');
      if (t === 'PRE') return `\`\`\`\n${c.innerText}\n\`\`\``;
      return c.children.length ? block(c) : inline(c).trim();
    }).filter((s) => s.trim()).join('\n\n');
    return block(root) || root.innerText.trim();
  };

  window.__gemini = {
    state() {
      const links = [...document.querySelectorAll('a[href]')].map((a) => a.href);
      return {
        host: location.hostname,
        signedIn: links.some((h) => /SignOutOptions/.test(h)),
        signInLink: links.some((h) => /ServiceLogin|\/signin/.test(h)),
        editor: !!editor(),
        ready: document.readyState,
      };
    },

    /** Temporary chat on, then the model and thinking level (null leaves one as it is). */
    async prepare(model, thinking) {
      // Fail closed: without a temporary chat the whole brief (premise, cast, voice) and the chapter would be
      // saved to the account's Gemini history. The switch is only recognised by its (English) label.
      const tempSwitch = () => [...document.querySelectorAll('button[aria-label]')]
        .find((b) => /temporary chat/i.test(b.getAttribute('aria-label')));
      const offersTurnOn = (b) => /^turn on temporary chat$/i.test(b?.getAttribute('aria-label') ?? '');
      let pressed = false;
      if (offersTurnOn(tempSwitch())) {
        press(tempSwitch());
        pressed = true;
        for (let i = 0; i < 20 && offersTurnOn(tempSwitch()); i++) await sleep(200);
      }
      const after = tempSwitch();
      const temporary = after ? !offersTurnOn(after) : pressed;
      if (!temporary) {
        return { error: 'ui', message: 'could not turn on Gemini\'s temporary chat, so nothing was sent (the brief and the chapter would otherwise be saved to your Gemini history)' };
      }
      if (model) {
        if (!(await openMenu())) return { error: 'ui', message: 'could not open the Gemini model picker' };
        const want = model.toLowerCase();
        const item = menuItems().find((i) => i.getAttribute('role') === 'menuitemradio' &&
          (want === 'auto' ? firstLine(i) === 'Auto' : new RegExp(`\\b${want}\\b`, 'i').test(i.innerText)));
        if (!item) { await closeMenu(); return { error: 'usage', message: `Gemini has no ${model} model` }; }
        if (/upsell/i.test(item.getAttribute('data-test-id') ?? '')) {
          await closeMenu();
          return { error: 'model_unavailable', message: `${model} is not included in this Google account's plan` };
        }
        if (item.getAttribute('aria-checked') !== 'true') { press(item); await sleep(900); }
        await closeMenu();
      }
      if (thinking) {
        if (!(await openMenu())) return { error: 'ui', message: 'could not open the Gemini model picker' };
        const header = menuItems().find((i) => i.getAttribute('role') === 'menuitem' && /Thinking level/.test(i.innerText));
        if (!header) { await closeMenu(); return { error: 'usage', message: 'this model has no thinking levels' }; }
        if (!menuItems().some((i) => /^(Low|Medium|High)$/.test(firstLine(i)))) { press(header); await sleep(500); }
        const want = thinking[0].toUpperCase() + thinking.slice(1).toLowerCase();
        const item = menuItems().find((i) => i.getAttribute('role') === 'menuitemradio' && firstLine(i) === want);
        if (!item) { await closeMenu(); return { error: 'usage', message: `no ${thinking} thinking level` }; }
        if (item.getAttribute('aria-checked') !== 'true') { press(item); await sleep(900); }
        await closeMenu();
      }
      const now = await readPicker();
      await closeMenu();
      if (model && now?.model?.toLowerCase() !== model.toLowerCase()) return { error: 'ui', message: `Gemini stayed on ${now?.model}` };
      if (thinking && now?.thinking?.toLowerCase() !== thinking.toLowerCase()) return { error: 'ui', message: `Gemini stayed on ${now?.thinking} thinking` };
      return { ok: true, model: now?.model ?? null, thinking: now?.thinking ?? null, temporary };
    },

    async send(prompt) {
      const e = editor();
      if (!e) return { error: 'ui', message: 'could not find the Gemini message box' };
      window.__geminiBefore = document.querySelectorAll('model-response').length;
      e.focus();
      document.execCommand('insertText', false, prompt);
      await sleep(600);
      if ((e.innerText || '').trim().length < Math.min(prompt.length, 200) / 2) return { error: 'ui', message: 'could not type into the Gemini message box' };
      for (let i = 0; i < 30; i++) {
        const b = document.querySelector('button.send-button, button[aria-label*="Send message" i]');
        if (b && !b.disabled && b.getAttribute('aria-disabled') !== 'true') { b.click(); return { ok: true }; }
        await sleep(300);
      }
      return { error: 'ui', message: 'the Gemini Send button stayed disabled' };
    },

    /** The newest reply so far, and whether Gemini is still writing it. */
    poll() {
      const all = document.querySelectorAll('model-response');
      if (all.length <= (window.__geminiBefore ?? 0)) return { text: '', busy: true };
      const last = all[all.length - 1];
      const root = last.querySelector('message-content .markdown') || last.querySelector('message-content') || last;
      const busy = !!document.querySelector('button[aria-label*="Stop" i], .stop-icon, [data-test-id="stop-button"]') ||
        !!last.querySelector('.loading, [class*="thinking-in-progress"]');
      return { text: toMarkdown(root), busy };
    },
  };
})();
