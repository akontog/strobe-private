import React from 'react';

function parseInlineMarkdown(text) {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('*') && part.endsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

/** Renders the small Markdown subset used by activity text and theory. */
export default function MarkdownContent({ markdown }) {
  const blocks = String(markdown || '').trim().split(/\n\s*\n/).filter(Boolean);
  return blocks.map((block, index) => {
    const heading = block.match(/^(#{2,6})\s+(.+)$/);
    if (heading) return <h3 key={index}>{parseInlineMarkdown(heading[2])}</h3>;
    const lines = block.split('\n');
    if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
      return <ul key={index}>{lines.map((line, itemIndex) => (
        <li key={itemIndex}>{parseInlineMarkdown(line.replace(/^\s*[-*]\s+/, ''))}</li>
      ))}</ul>;
    }
    return <p key={index}>{parseInlineMarkdown(lines.join(' '))}</p>;
  });
}
