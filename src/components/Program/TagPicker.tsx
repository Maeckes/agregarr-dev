import { PlusIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useRef, useState } from 'react';
import useSWR from 'swr';

interface TagPickerProps {
  tags: string[];
  onChange: (tags: string[]) => void;
  placeholder?: string;
  /** Suggestions shown before typing */
  max?: number;
}

const norm = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9+]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** A tag key as people read it: "hong-kong-cinema" -> "hong kong cinema" */
export const tagLabel = (t: string) => t.replace(/-/g, ' ');

/** The chip being dragged, so the picker it leaves can drop it */
let dragging: { from: object; tag: string; remove: () => void } | null = null;

/** For other drop targets (a list's tags): the tag being dragged */
export const draggedTag = () => dragging?.tag ?? null;

/** Let other chips (a list's tags) be dragged; remove runs on a move */
export const startTagDrag = (
  from: object,
  tag: string,
  remove: () => void = () => undefined
) => {
  dragging = { from, tag, remove };
};
/** Take the dragged chip at a drop: its tag and how to remove it */
export const takeTagDrag = () => {
  const d = dragging;
  dragging = null;
  return d;
};
export const endTagDrag = () => {
  dragging = null;
};

/** Chosen tags as chips, known tags to pick, and a field for a new one */
const TagPicker = ({
  tags,
  onChange,
  placeholder = 'Add tag',
  max = 12,
}: TagPickerProps) => {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [over, setOver] = useState(false);
  const self = useRef({});
  const { data } = useSWR<{ tags: { tag: string; count: number }[] }>(
    '/api/v1/program/tags'
  );

  const chosen = new Set(tags.map(norm));
  const q = norm(text);
  const known = (data?.tags ?? []).filter((t) => !chosen.has(t.tag));
  const options = (
    q
      ? known.filter((t) => t.tag.includes(q))
      : [...known].sort((a, b) => b.count - a.count)
  ).slice(0, q ? 20 : max);
  const isNew = !!q && !chosen.has(q) && !known.some((t) => t.tag === q);

  const add = (tag: string) => {
    const value = tag.trim();
    if (!value || chosen.has(norm(value))) return;
    onChange([...tags, value]);
    setText('');
  };

  return (
    <div>
      <div
        onDragOver={(e) => {
          if (!dragging || dragging.from === self.current) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const d = dragging;
          if (!d || d.from === self.current) return;
          dragging = null;
          if (!chosen.has(norm(d.tag))) onChange([...tags, d.tag]);
          d.remove();
        }}
        className={`flex flex-wrap items-center gap-1.5 rounded-md border bg-gray-700 px-2 py-1.5 ${
          over ? 'border-orange-500 ring-1 ring-orange-500' : 'border-gray-500'
        }`}
      >
        {tags.map((t, i) => (
          <span
            key={`${t}-${i}`}
            draggable
            title="Drag to reorder or to another tag field"
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', t);
              dragging = {
                from: self.current,
                tag: t,
                remove: () => onChange(tags.filter((_, j) => j !== i)),
              };
            }}
            onDragEnd={() => {
              dragging = null;
            }}
            onDragOver={(e) => {
              if (dragging?.from === self.current) e.preventDefault();
            }}
            onDrop={(e) => {
              const d = dragging;
              if (!d || d.from !== self.current) return;
              e.preventDefault();
              e.stopPropagation();
              dragging = null;
              // Move the dragged chip in front of this one
              const from = tags.indexOf(d.tag);
              if (from < 0 || from === i) return;
              const next = tags.filter((_, j) => j !== from);
              next.splice(from < i ? i - 1 : i, 0, d.tag);
              onChange(next);
            }}
            className="flex cursor-grab items-center gap-1 rounded bg-orange-900/50 py-0.5 pl-2 pr-1 text-sm text-orange-100 active:cursor-grabbing"
          >
            {tagLabel(t)}
            <button
              type="button"
              aria-label={`Remove ${t}`}
              onClick={() => onChange(tags.filter((_, j) => j !== i))}
              className="rounded text-orange-300 hover:text-white"
            >
              <XMarkIcon className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
        <input
          className="min-w-[8rem] flex-1 border-0 bg-transparent p-0.5 text-sm text-white placeholder-gray-400 focus:ring-0"
          placeholder={placeholder}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(options[0] && !isNew ? options[0].tag : text);
            }
            if (e.key === 'Backspace' && !text && tags.length) {
              onChange(tags.slice(0, -1));
            }
          }}
        />
      </div>
      {(focused || q) && (isNew || options.length > 0) && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {isNew && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(text)}
              className="flex items-center gap-1 rounded bg-orange-600 px-2 py-0.5 text-xs text-white hover:bg-orange-500"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Add “{text.trim()}”
            </button>
          )}
          {options.map((t) => (
            <button
              key={t.tag}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => add(t.tag)}
              className="rounded bg-stone-700 px-2 py-0.5 text-xs text-gray-200 hover:bg-stone-600 hover:text-white"
            >
              {tagLabel(t.tag)}
              <span className="ml-1 text-gray-500">{t.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default TagPicker;
