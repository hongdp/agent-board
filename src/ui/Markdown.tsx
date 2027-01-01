import { Fragment, useMemo, type ReactNode } from 'react';
import {
  parseMarkdownBlocks,
  type InlineNode,
  type MarkdownBlock,
  type TableAlignment,
} from './markdown-parser.js';

interface MarkdownProps {
  content: string;
  tableAriaLabel?: string;
  taskDoneLabel?: string;
  taskTodoLabel?: string;
}

function alignClass(alignment: TableAlignment): string {
  if (alignment === 'center') return 'ab-md-align-center';
  if (alignment === 'right') return 'ab-md-align-right';
  return 'ab-md-align-left';
}

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.value}</Fragment>;
      case 'break':
        return <br key={key} />;
      case 'code':
        return <code key={key}>{node.value}</code>;
      case 'strong':
        return <strong key={key}>{renderInline(node.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.children, key)}</em>;
      case 'del':
        return <del key={key}>{renderInline(node.children, key)}</del>;
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="ab-md-link"
          >
            {renderInline(node.children, key)}
          </a>
        );
    }
  });
}

function renderBlock(
  block: MarkdownBlock,
  key: string,
  opts: { tableAriaLabel: string; taskDoneLabel: string; taskTodoLabel: string },
): ReactNode {
  switch (block.type) {
    case 'heading': {
      const children = renderInline(block.children, key);
      if (block.level === 1) return <h4 key={key} className="ab-md-h1">{children}</h4>;
      if (block.level === 2) return <h4 key={key} className="ab-md-h2">{children}</h4>;
      if (block.level === 3) return <h5 key={key} className="ab-md-h3">{children}</h5>;
      return <h6 key={key} className="ab-md-h4">{children}</h6>;
    }
    case 'paragraph':
      return <p key={key}>{renderInline(block.children, key)}</p>;
    case 'code':
      return (
        <div key={key} className="ab-md-code-block">
          {block.lang && <div className="ab-md-code-lang">{block.lang}</div>}
          <pre className="ab-md-pre">
            <code>{block.value}</code>
          </pre>
        </div>
      );
    case 'blockquote':
      return (
        <blockquote key={key}>
          {block.blocks.map((child, idx) => renderBlock(child, `${key}-q${idx}`, opts))}
        </blockquote>
      );
    case 'list': {
      const items = block.items.map((item, idx) => {
        const itemKey = `${key}-i${idx}`;
        const rendered = item.blocks.map((child, cIdx) => {
          // Keep tight single-paragraph list items crisp without extra bottom gap
          if (child.type === 'paragraph' && item.blocks.length === 1) {
            return <Fragment key={`${itemKey}-c${cIdx}`}>{renderInline(child.children, `${itemKey}-c${cIdx}`)}</Fragment>;
          }
          return renderBlock(child, `${itemKey}-c${cIdx}`, opts);
        });
        if (item.checked !== undefined) {
          return (
            <li key={itemKey} className="ab-md-task-item">
              <input
                type="checkbox"
                className="ab-md-checkbox"
                checked={item.checked}
                disabled
                readOnly
                aria-label={item.checked ? opts.taskDoneLabel : opts.taskTodoLabel}
              />
              <div className="ab-md-task-content">{rendered}</div>
            </li>
          );
        }
        return <li key={itemKey}>{rendered}</li>;
      });
      if (block.ordered) {
        return (
          <ol key={key} start={block.start !== 1 ? block.start : undefined}>
            {items}
          </ol>
        );
      }
      return <ul key={key}>{items}</ul>;
    }
    case 'table':
      return (
        <div
          key={key}
          className="ab-md-table-wrap"
          tabIndex={0}
          role="region"
          aria-label={opts.tableAriaLabel}
        >
          <table className="ab-md-table">
            <thead>
              <tr>
                {block.header.map((cell, cIdx) => (
                  <th key={`${key}-h${cIdx}`} scope="col" className={alignClass(block.alignments[cIdx] ?? 'left')}>
                    {renderInline(cell, `${key}-h${cIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={`${key}-r${rIdx}`}>
                  {row.map((cell, cIdx) => (
                    <td key={`${key}-r${rIdx}-c${cIdx}`} className={alignClass(block.alignments[cIdx] ?? 'left')}>
                      {renderInline(cell, `${key}-r${rIdx}-c${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'hr':
      return <hr key={key} />;
  }
}

export function Markdown({
  content,
  tableAriaLabel = 'Table',
  taskDoneLabel = 'Completed',
  taskTodoLabel = 'Not completed',
}: MarkdownProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  const opts = { tableAriaLabel, taskDoneLabel, taskTodoLabel };
  if (blocks.length === 0) return null;
  return (
    <div className="ab-md">
      {blocks.map((block, idx) => renderBlock(block, `b${idx}`, opts))}
    </div>
  );
}
