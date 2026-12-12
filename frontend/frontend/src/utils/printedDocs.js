import { useEffect, useState } from 'react';
import { api } from '../api/client';

const STORAGE_KEY = 'medicare_printed_docs';
const EVENT_NAME = 'medicare:doc-printed';

function readLocalMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

let memoryMap = readLocalMap();

function writeLocalMap(next) {
  memoryMap = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function isDocumentPrinted(docKey) {
  return Boolean(docKey && memoryMap[docKey]);
}

export function markDocumentPrinted(docKey, label) {
  if (!docKey) return;

  const keys = Array.isArray(docKey) ? docKey.filter(Boolean) : [docKey];
  if (keys.length === 0) return;

  const now = new Date().toISOString();
  const next = { ...memoryMap };
  for (const key of keys) next[key] = now;
  writeLocalMap(next);

  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { keys } }));

  for (const key of keys) {
    api('/dashboard/printed', {
      method: 'POST',
      body: { docKey: key, label: label || key }
    }).catch(() => {});
  }
}

export function usePrintedDocs(keys = []) {
  const joinedKeys = [...new Set((keys || []).filter(Boolean))].sort().join(',');
  const [map, setMap] = useState(() => ({ ...memoryMap }));

  useEffect(() => {
    const onSync = () => setMap({ ...memoryMap });
    window.addEventListener(EVENT_NAME, onSync);
    return () => window.removeEventListener(EVENT_NAME, onSync);
  }, []);

  useEffect(() => {
    if (!joinedKeys) return undefined;

    let live = true;
    api('/dashboard/printed', { params: { keys: joinedKeys } })
      .then(res => {
        if (!live) return;
        const remote = res.data?.printed || {};
        if (Object.keys(remote).length > 0) {
          const merged = { ...memoryMap, ...remote };
          writeLocalMap(merged);
          setMap(merged);
        }
      })
      .catch(() => {});

    return () => {
      live = false;
    };
  }, [joinedKeys]);

  return {
    printedMap: map,
    isPrinted: key => Boolean(key && (map[key] || memoryMap[key])),
    markPrinted: markDocumentPrinted
  };
}

export function safeFileName(name) {
  return String(name || 'document')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'document';
}

export function printWithTitle(printTitle, onAfterMark) {
  const prevTitle = document.title;
  const nextTitle = safeFileName(printTitle || prevTitle);
  document.title = nextTitle;

  document.documentElement.classList.add('printing-doc');

  const restore = () => {
    document.title = prevTitle;
    document.documentElement.classList.remove('printing-doc');
    window.removeEventListener('afterprint', restore);
  };

  window.addEventListener('afterprint', restore);
  onAfterMark?.();
  window.print();
  setTimeout(restore, 1500);
}

export function downloadPrintableHtml(fileName, element) {
  if (!element) return false;

  const clone = element.cloneNode(true);
  const origImgs = element.querySelectorAll('img');
  const cloneImgs = clone.querySelectorAll('img');

  origImgs.forEach((img, idx) => {
    const targetImg = cloneImgs[idx];
    if (!targetImg || !img.complete || !img.naturalWidth) return;

    try {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext('2d').drawImage(img, 0, 0);
      targetImg.setAttribute('src', canvas.toDataURL('image/png'));
    } catch {
      // keep existing src if canvas export fails
    }
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${safeFileName(fileName)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #111; margin: 24px; background: #fff; }
  table { border-collapse: collapse; width: 100%; }
  @media print { body { margin: 12mm; } }
</style>
</head>
<body>
${clone.innerHTML}
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${safeFileName(fileName)}.html`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}
