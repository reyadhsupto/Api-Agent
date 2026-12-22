'use client';

import React, { useMemo, useState } from 'react';

/** Pretty-print an XML string with indentation for the Raw beautified view. */
export function beautifyXml(xmlText: string): string | null {
  const trimmed = xmlText.trim();
  if (!trimmed.startsWith('<') || typeof window === 'undefined') return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'application/xml');
    if (doc.querySelector('parsererror')) return null;
    const lines: string[] = [];
    const walk = (node: Element, depth: number) => {
      const pad = '  '.repeat(depth);
      const attrs = Array.from(node.attributes)
        .map((a) => ` ${a.name}="${a.value}"`)
        .join('');
      const children = Array.from(node.children);
      const text = children.length === 0 ? (node.textContent || '').trim() : '';
      if (children.length === 0) {
        if (text) {
          lines.push(`${pad}<${node.tagName}${attrs}>${text}</${node.tagName}>`);
        } else {
          lines.push(`${pad}<${node.tagName}${attrs} />`);
        }
        return;
      }
      lines.push(`${pad}<${node.tagName}${attrs}>`);
      children.forEach((child) => walk(child, depth + 1));
      lines.push(`${pad}</${node.tagName}>`);
    };
    if (doc.documentElement) walk(doc.documentElement, 0);
    return lines.join('\n');
  } catch {
    return null;
  }
}

interface JsonNodeProps {
  label?: string;
  value: unknown;
  depth: number;
  defaultOpenDepth: number;
  expandAllSignal: number;
  collapseAllSignal: number;
}

function JsonNode({
  label,
  value,
  depth,
  defaultOpenDepth,
  expandAllSignal,
  collapseAllSignal,
}: JsonNodeProps) {
  const [open, setOpen] = useState(depth < defaultOpenDepth);

  React.useEffect(() => {
    if (expandAllSignal > 0) setOpen(true);
  }, [expandAllSignal]);

  React.useEffect(() => {
    if (collapseAllSignal > 0) setOpen(depth === 0);
  }, [collapseAllSignal, depth]);

  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === 'object';

  if (!isObject) {
    const rendered = typeof value === 'string'
      ? <span className="text-ok">{JSON.stringify(value)}</span>
      : typeof value === 'number'
        ? <span className="text-info">{String(value)}</span>
        : typeof value === 'boolean'
          ? <span className="text-warn">{String(value)}</span>
          : <span className="text-text-mute">null</span>;
    return (
      <div className="pl-4 font-mono text-body-sm leading-relaxed">
        {label !== undefined ? <span className="text-accent">&quot;{label}&quot;: </span> : null}
        {rendered}
      </div>
    );
  }

  const entries = isArray
    ? (value as unknown[]).map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  const openBracket = isArray ? '[' : '{';
  const closeBracket = isArray ? ']' : '}';

  return (
    <div className="pl-3 font-mono text-body-sm leading-relaxed">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded px-1 text-left hover:bg-hover"
      >
        <span className="inline-block w-3 text-center text-micro text-text-mute">
          {open ? '▾' : '▸'}
        </span>
        {label !== undefined ? <span className="text-accent">&quot;{label}&quot;: </span> : null}
        <span className="text-text-dim">{openBracket}</span>
        {!open ? (
          <span className="rounded bg-panel-alt px-1 text-micro text-text-mute">
            {entries.length} {isArray ? 'items' : 'keys'}
          </span>
        ) : null}
        {!open ? <span className="text-text-dim">{closeBracket}</span> : null}
      </button>
      {open ? (
        <div className="ml-2 border-l border-line-soft pl-2">
          {entries.map(([k, v]) => (
            <JsonNode
              key={k}
              label={isArray ? undefined : k}
              value={v}
              depth={depth + 1}
              defaultOpenDepth={defaultOpenDepth}
              expandAllSignal={expandAllSignal}
              collapseAllSignal={collapseAllSignal}
            />
          ))}
          <div className="pl-1 text-text-dim">{closeBracket}</div>
        </div>
      ) : null}
    </div>
  );
}

interface XmlTreeNode {
  tag: string;
  attrs: Array<[string, string]>;
  text: string;
  children: XmlTreeNode[];
}

function parseXmlTree(xmlText: string): XmlTreeNode | null {
  const trimmed = xmlText.trim();
  if (!trimmed.startsWith('<') || typeof window === 'undefined') return null;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, 'application/xml');
    if (doc.querySelector('parsererror') || !doc.documentElement) return null;
    const toNode = (el: Element): XmlTreeNode => {
      const children = Array.from(el.children).map(toNode);
      return {
        tag: el.tagName,
        attrs: Array.from(el.attributes).map((a) => [a.name, a.value]),
        text: children.length === 0 ? (el.textContent || '').trim() : '',
        children,
      };
    };
    return toNode(doc.documentElement);
  } catch {
    return null;
  }
}

function XmlNodeView({
  node,
  depth,
  expandAllSignal,
  collapseAllSignal,
}: {
  node: XmlTreeNode;
  depth: number;
  expandAllSignal: number;
  collapseAllSignal: number;
}) {
  const [open, setOpen] = useState(depth < 2);

  React.useEffect(() => {
    if (expandAllSignal > 0) setOpen(true);
  }, [expandAllSignal]);

  React.useEffect(() => {
    if (collapseAllSignal > 0) setOpen(depth === 0);
  }, [collapseAllSignal, depth]);

  const attrText = node.attrs.map(([k, v]) => ` ${k}="${v}"`).join('');
  if (node.children.length === 0) {
    return (
      <div className="pl-4 font-mono text-body-sm leading-relaxed">
        <span className="text-accent">&lt;{node.tag}{attrText}&gt;</span>
        {node.text ? <span className="text-ok">{node.text}</span> : null}
        <span className="text-accent">&lt;/{node.tag}&gt;</span>
      </div>
    );
  }

  return (
    <div className="pl-3 font-mono text-body-sm leading-relaxed">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded px-1 text-left hover:bg-hover"
      >
        <span className="inline-block w-3 text-center text-micro text-text-mute">
          {open ? '▾' : '▸'}
        </span>
        <span className="text-accent">&lt;{node.tag}{attrText}&gt;</span>
        {!open ? (
          <span className="rounded bg-panel-alt px-1 text-micro text-text-mute">
            {node.children.length} nodes
          </span>
        ) : null}
        {!open ? <span className="text-accent">&lt;/{node.tag}&gt;</span> : null}
      </button>
      {open ? (
        <div className="ml-2 border-l border-line-soft pl-2">
          {node.children.map((child, idx) => (
            <XmlNodeView
              key={`${child.tag}-${idx}`}
              node={child}
              depth={depth + 1}
              expandAllSignal={expandAllSignal}
              collapseAllSignal={collapseAllSignal}
            />
          ))}
          <div className="pl-1 text-accent">&lt;/{node.tag}&gt;</div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Interactive collapsible tree viewer for JSON and XML responses with breakpoints.
 *
 * With `fill`, the viewer takes the height of its parent instead of capping
 * itself, and leaves out its caption, for panes that scroll on their own.
 */
export default function ResponseTree({
  text,
  expandAllSignal = 0,
  collapseAllSignal = 0,
  fill = false,
}: {
  text: string;
  expandAllSignal?: number;
  collapseAllSignal?: number;
  fill?: boolean;
}) {
  const height = fill ? 'h-full min-h-0' : 'max-h-[420px]';
  const parsedJson = useMemo(() => {
    const trimmed = text.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
    try {
      return { value: JSON.parse(trimmed) };
    } catch {
      return null;
    }
  }, [text]);

  const parsedXml = useMemo(() => {
    if (parsedJson) return null;
    return parseXmlTree(text);
  }, [text, parsedJson]);

  if (!parsedJson && !parsedXml) {
    return (
      <pre className={`aa-scroll ${height} overflow-auto whitespace-pre-wrap break-words rounded-lg border border-line-soft bg-panel-alt p-3 font-mono text-body-sm leading-relaxed text-text`}>
        {text || 'Empty response body'}
      </pre>
    );
  }

  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col' : 'flex flex-col gap-1.5'}>
      {fill ? null : (
        <div className="flex items-center justify-end">
          <span className="text-caption text-text-mute">
            {parsedJson ? 'JSON breakpoints' : 'XML breakpoints'}
          </span>
        </div>
      )}
      <div className={`aa-scroll ${height} overflow-auto rounded-lg border border-line-soft bg-panel-alt p-3`}>
        {parsedJson ? (
          <JsonNode
            value={parsedJson.value}
            depth={0}
            defaultOpenDepth={2}
            expandAllSignal={expandAllSignal}
            collapseAllSignal={collapseAllSignal}
          />
        ) : parsedXml ? (
          <XmlNodeView
            node={parsedXml}
            depth={0}
            expandAllSignal={expandAllSignal}
            collapseAllSignal={collapseAllSignal}
          />
        ) : null}
      </div>
    </div>
  );
}
