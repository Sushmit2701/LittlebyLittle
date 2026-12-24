// Small DOM helpers. Note text only ever goes in through text nodes.

// el('button', { class: 'x', onclick: fn, 'aria-label': 'y' }, child, 'text')
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'class') node.className = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export function emptyState(title, body) {
  return el('div', { class: 'empty' }, el('h2', {}, title), el('p', {}, body));
}

let toastTimer = null;

export function toast(message) {
  const box = document.getElementById('toast');
  // An open sheet covers the page, so the message has to sit inside it.
  (document.querySelector('dialog[open]') ?? document.body).append(box);
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 2600);
}

// A button that needs a second tap before it does anything.
export function twoTapButton(label, confirmLabel, action, props = {}) {
  let armed = false;
  let timer = null;
  const button = el('button', { type: 'button', ...props }, label);
  button.addEventListener('click', () => {
    if (armed) {
      clearTimeout(timer);
      action();
      return;
    }
    armed = true;
    button.textContent = confirmLabel;
    button.classList.add('armed');
    timer = setTimeout(() => {
      armed = false;
      button.textContent = label;
      button.classList.remove('armed');
    }, 4000);
  });
  return button;
}

// Copies text. If the browser refuses, shows it in a box to copy by hand.
export async function copyText(text, fallbackHost) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    const box = el('textarea', { class: 'copy-box', readonly: true, rows: '8', 'aria-label': 'Text to copy' });
    box.value = text;
    fallbackHost.querySelector('.copy-box')?.remove();
    fallbackHost.append(box);
    box.focus();
    box.select();
    toast('Select the text and copy it');
  }
}

// A bottom sheet built on <dialog>, which gives Escape and a focus trap.
// Tapping the backdrop also closes it. Returns { dialog, close }.
export function openSheet(className, onClose = () => {}) {
  const dialog = el('dialog', { class: `sheet ${className}` });
  const viewport = window.visualViewport;

  // Keep the sheet above the iPhone keyboard.
  const fit = () => {
    if (!viewport) return;
    const below = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    dialog.style.setProperty('--sheet-bottom', `${below}px`);
    dialog.style.setProperty('--sheet-height', `${viewport.height}px`);
  };

  // Runs at once when closed from code. The "close" event (Escape) arrives
  // later, and two sheets must never overlap in the meantime.
  let gone = false;
  const cleanUp = () => {
    if (gone) return;
    gone = true;
    viewport?.removeEventListener('resize', fit);
    viewport?.removeEventListener('scroll', fit);
    document.body.append(document.getElementById('toast'));
    dialog.remove();
    document.body.classList.remove('sheet-open');
    onClose();
  };
  const close = () => {
    if (dialog.open) dialog.close();
    cleanUp();
  };

  let pressedBackdrop = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    // Ignore a text selection that was dragged out onto the backdrop.
    if (event.target === dialog && pressedBackdrop) close();
  });
  dialog.addEventListener('close', cleanUp);

  document.body.append(dialog);
  document.body.classList.add('sheet-open');
  viewport?.addEventListener('resize', fit);
  viewport?.addEventListener('scroll', fit);
  fit();
  return { dialog, close };
}
