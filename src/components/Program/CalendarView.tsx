import type { ProgramCollection } from '@app/components/Program/types';
import {
  isOff,
  rowColor,
  segmentOn,
  themeLabel,
} from '@app/components/Program/types';
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import { useState } from 'react';

interface CalendarViewProps {
  from: string;
  days: number;
  collections: ProgramCollection[];
  onDay: (iso: string) => void;
  onRow: (collection: ProgramCollection) => void;
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;

const CalendarView = ({
  from,
  days,
  collections,
  onDay,
  onRow,
}: CalendarViewProps) => {
  const first = new Date(`${from}T12:00:00`);
  const [offset, setOffset] = useState(0);
  const month = new Date(first.getFullYear(), first.getMonth() + offset, 1);
  const lastOffset = Math.floor(days / 31);

  // Monday-first grid covering the whole month
  const start = new Date(month);
  start.setDate(1 - ((month.getDay() + 6) % 7));
  const lead = (month.getDay() + 6) % 7;
  const inMonthDays = new Date(
    month.getFullYear(),
    month.getMonth() + 1,
    0
  ).getDate();
  const cells: Date[] = Array.from(
    { length: Math.ceil((lead + inMonthDays) / 7) * 7 },
    (_, i) =>
      new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, 12)
  );

  const all = collections.map((c, i) => ({ c, color: rowColor(i) }));
  const rows = all.filter(({ c }) => !isOff(c));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {all.map(({ c, color }) => (
          <button
            key={c.id}
            type="button"
            onClick={() => onRow(c)}
            title={isOff(c) ? 'Off' : undefined}
            className={`flex items-center gap-2 rounded-md px-2 py-1 text-sm text-gray-200 hover:bg-stone-800 ${
              isOff(c) ? 'line-through opacity-40' : ''
            }`}
          >
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ background: color }}
            />
            {c.displayName ?? c.name}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label="Previous month"
          disabled={offset === 0}
          onClick={() => setOffset(offset - 1)}
          className="rounded-md p-1 text-gray-300 hover:bg-stone-800 disabled:opacity-30"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>
        <div className="w-40 text-center text-lg font-semibold text-white">
          {month.toLocaleDateString('en-GB', {
            month: 'long',
            year: 'numeric',
          })}
        </div>
        <button
          type="button"
          aria-label="Next month"
          disabled={offset >= lastOffset}
          onClick={() => setOffset(offset + 1)}
          className="rounded-md p-1 text-gray-300 hover:bg-stone-800 disabled:opacity-30"
        >
          <ChevronRightIcon className="h-5 w-5" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-md bg-stone-700">
        {WEEKDAYS.map((w) => (
          <div
            key={w}
            className="bg-stone-900 px-2 py-1 text-xs font-semibold text-gray-400"
          >
            {w}
          </div>
        ))}
        {cells.map((d) => {
          const day = iso(d);
          const inMonth = d.getMonth() === month.getMonth();
          const known = day >= from;
          return (
            <button
              key={day}
              type="button"
              disabled={!known}
              onClick={() => onDay(day)}
              className={`min-h-[7rem] bg-stone-900 p-1.5 text-left align-top hover:bg-stone-800 disabled:cursor-default disabled:hover:bg-stone-900 ${
                inMonth ? '' : 'opacity-40'
              }`}
            >
              <div
                className={`mb-1 text-xs ${
                  day === from
                    ? 'inline-block rounded-full bg-orange-600 px-1.5 font-semibold text-white'
                    : 'text-gray-400'
                }`}
              >
                {d.getDate()}
              </div>
              {known && (
                <div className="space-y-0.5">
                  {rows.map(({ c, color }) => {
                    const s = segmentOn(c, day);
                    if (!s?.theme) return null;
                    const event = s.source === 'event';
                    return (
                      <div
                        key={c.id}
                        title={`${c.displayName ?? c.name}: ${
                          s.eventName ? `${s.eventName} (${s.theme})` : s.theme
                        }`}
                        className={`flex items-center gap-1 truncate rounded px-1 text-xs ${
                          event ? 'font-semibold text-white' : 'text-gray-300'
                        }`}
                        style={event ? { background: color } : undefined}
                      >
                        {!event && (
                          <span
                            className="h-1.5 w-1.5 shrink-0 rounded-full"
                            style={{ background: color }}
                          />
                        )}
                        <span className="truncate">
                          {s.eventName ?? themeLabel(s.theme)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default CalendarView;
