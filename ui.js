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
