// Classifies the reason text of a blocked Sonarr/Radarr import (the queue
// record's statusMessages, joined with '; ' by the client libs) into a short
// label plus plain-words guidance. Pure; no I/O.
//
// `forceAllowed` is false for classes where forcing the import through would
// be unsafe (an executable inside the release). Marquee never blocklists or
// deletes from this panel, so the guidance for those says to act in Sonarr.

const EXECUTABLE_RE = /executable file|\.(exe|bat|cmd|scr|msi|com|vbs|ps1|jar)\b/i;
const TBA_RE = /\bTBA\b.*title|title.*\bTBA\b|recently aired/i;
const SAMPLE_RE = /\bsample\b/i;

function firstMessage(detail) {
  const first = String(detail || '').split(';')[0].trim();
  return first.length > 200 ? first.slice(0, 197) + '...' : first;
}

function classifyImportBlock(detail) {
  const text = String(detail || '').trim();
  if (!text) return { kind: 'unknown', label: 'Import blocked', guidance: 'No reason was reported.', forceAllowed: true };
  // Executable check first: it must win over any other message in the list.
  if (EXECUTABLE_RE.test(text)) {
    return {
      kind: 'executable',
      label: 'Executable file in release',
      guidance: 'Release contains an executable file — likely unsafe. Do not force-import; remove it in Sonarr.',
      forceAllowed: false,
    };
  }
  if (TBA_RE.test(text)) {
    return {
      kind: 'tbaTitle',
      label: 'Waiting for episode title',
      guidance: 'Waiting for the episode title; will import by itself or use Force import.',
      forceAllowed: true,
    };
  }
  if (SAMPLE_RE.test(text)) {
    return { kind: 'sample', label: 'Sample file', guidance: firstMessage(text), forceAllowed: true };
  }
  return { kind: 'unknown', label: 'Import blocked', guidance: firstMessage(text), forceAllowed: true };
}

module.exports = { classifyImportBlock };
