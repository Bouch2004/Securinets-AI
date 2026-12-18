// rehype plugin: the newest characters of a streaming answer arrive "hot".
// Each char in the hot tail becomes <span class="hot"> with a negative
// animation-delay equal to its age, so re-renders never restart the cooling,
// and the leading edge shows a scrambled glyph for one frame (decrypt look).
const SCRAMBLE = '!<>-_\\/[]{}=+*^?#$%01';

export default function rehypeHeat({ hotTail = 0, coolMs = 1100 } = {}) {
  return (tree) => {
    if (hotTail <= 0) return;
    const texts = [];
    (function walk(node, parent) {
      if (node.type === 'text') texts.push({ node, parent });
      else if (node.children) for (const c of node.children) walk(c, node);
    })(tree, null);
    const total = texts.reduce((n, t) => n + t.node.value.length, 0);
    const start = Math.max(0, total - hotTail);
    let pos = 0;
    for (const { node, parent } of texts) {
      const len = node.value.length;
      const end = pos + len;
      if (end > start && parent) {
        const cut = Math.max(0, start - pos);
        const out = [];
        if (cut > 0) out.push({ type: 'text', value: node.value.slice(0, cut) });
        for (let i = cut; i < len; i++) {
          const ch = node.value[i];
          const fromEnd = total - (pos + i) - 1;
          if (/\s/.test(ch)) { out.push({ type: 'text', value: ch }); continue; }
          const age = Math.round((fromEnd / Math.max(1, hotTail)) * coolMs);
          const glyph = fromEnd < 2 ? SCRAMBLE[(Math.random() * SCRAMBLE.length) | 0] : ch;
          out.push({ type: 'element', tagName: 'span', properties: { className: ['hot'], style: `animation-delay:-${age}ms` }, children: [{ type: 'text', value: glyph }] });
        }
        const idx = parent.children.indexOf(node);
        parent.children.splice(idx, 1, ...out);
      }
      pos = end;
    }
  };
}
