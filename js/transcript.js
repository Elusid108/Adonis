/** Printable copy of a conversation. The browser's print dialog turns it into a PDF. */

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Only inline images are embedded; anything else is dropped rather than linked. */
function safeImageSrc(src) {
    return typeof src === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+$/i.test(src) ? src : '';
}

const STYLES = `
@page { margin: 14mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font: 11pt/1.45 "Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif; color: #111827; background: #fff; }
header { display: flex; align-items: center; gap: 12px; padding-bottom: 10px; margin-bottom: 14px; border-bottom: 1px solid #d1d5db; }
header img { width: 56px; height: 56px; border-radius: 50%; object-fit: cover; }
header h1 { margin: 0; font-size: 16pt; }
header p { margin: 2px 0 0; font-size: 9pt; color: #6b7280; }
.row { display: flex; margin: 0 0 8px; break-inside: avoid; page-break-inside: avoid; }
.row.user { justify-content: flex-end; }
.bubble { max-width: 72%; border-radius: 14px; overflow: hidden; border: 1px solid #d1d5db; background: #f3f4f6; }
.row.user .bubble { background: #ede9fe; border-color: #c4b5fd; }
.who { font-size: 8pt; font-weight: 600; color: #6b7280; padding: 6px 12px 0; }
.text { padding: 4px 12px 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.bubble img { display: block; width: 100%; max-height: 110mm; object-fit: contain; background: #111827; }
.note { text-align: center; font-size: 8pt; color: #6b7280; text-transform: uppercase; letter-spacing: .06em; margin: 10px 0; break-inside: avoid; }
`;

/**
 * @param {{ name: string, portrait?: string, messages: Array<{role: string, text?: string, image?: string}>, exportedAt?: Date|string }} input
 * @returns {string} a complete HTML document
 */
export function buildTranscriptHtml({ name, portrait, messages, exportedAt }) {
    const his = (name || 'Him').trim() || 'Him';
    const list = (messages || []).filter(m => m && (m.text || m.image));
    const spoken = list.filter(m => m.role !== 'system').length;
    const when = exportedAt instanceof Date ? exportedAt.toLocaleString() : String(exportedAt || '');
    const avatar = safeImageSrc(portrait);

    const rows = list.map((m) => {
        if (m.role === 'system') return `<div class="note">${escapeHtml(m.text)}</div>`;
        const isUser = m.role === 'user';
        const img = safeImageSrc(m.image);
        return `<div class="row ${isUser ? 'user' : 'him'}"><div class="bubble">`
            + `<div class="who">${isUser ? 'You' : escapeHtml(his)}</div>`
            + (img ? `<img src="${img}" alt="Photo">` : '')
            + (m.text ? `<div class="text">${escapeHtml(m.text)}</div>` : '')
            + '</div></div>';
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(`Chat with ${his}`)}</title>
<style>${STYLES}</style>
</head>
<body>
<header>
${avatar ? `<img src="${avatar}" alt="">` : ''}
<div><h1>${escapeHtml(`Chat with ${his}`)}</h1><p>${escapeHtml([`${spoken} message${spoken === 1 ? '' : 's'}`, when && `exported ${when}`].filter(Boolean).join(' · '))}</p></div>
</header>
${rows}
</body>
</html>`;
}
