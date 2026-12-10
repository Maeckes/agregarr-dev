import TagPicker from '@app/components/Program/TagPicker';
import type {
  CollectionFormConfig,
  CollectionProgramConfig,
} from '@app/types/collections';
import { XMarkIcon } from '@heroicons/react/24/outline';
import { Field } from 'formik';
import type React from 'react';

type ProgramEvent = NonNullable<CollectionProgramConfig['events']>[number];

export const PRESETS: ProgramEvent[] = [
  {
    name: 'Christmas',
    start: '20-12',
    end: '26-12',
    theme: 'christmas, cozy',
  },
  { name: 'New Year', start: '30-12', end: '01-01', theme: 'new years eve' },
  { name: "Valentine's", start: '07-02', end: '14-02', theme: 'romance' },
  { name: 'Oscars', start: '01-03', end: '15-03', theme: 'oscar winners' },
  { name: 'Easter', start: 'easter-2', end: 'easter+1', theme: 'easter' },
  { name: 'Summer', start: '21-06', end: '31-08', theme: 'summer' },
  {
    name: 'Halloween',
    start: '15-10',
    end: '31-10',
    theme: 'halloween, horror',
  },
];

const DAY_SPEC =
  /^((\d{1,2})[-.](\d{1,2})|easter|good-friday|ascension|pentecost|advent1|thanksgiving)([+-]\d+)?$/i;

const isValidDay = (spec: string) =>
  DAY_SPEC.test(spec.trim().replace(/\s+/g, ''));

interface ProgramSectionProps {
  /** Events are edited on their own (Program page) */
  hideEvents?: boolean;
  /** Pick tags from the known ones (Program page) */
  tagPicker?: boolean;
  values: CollectionFormConfig;
  setFieldValue: (
    field: string,
    value: string | number | boolean | string[] | object | null
  ) => void;
  handleChange: (
    e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>
  ) => void;
}

const ProgramSection = ({
  hideEvents,
  tagPicker,
  values,
  setFieldValue,
  handleChange,
}: ProgramSectionProps) => {
  const program: CollectionProgramConfig = values.program ?? {};
  const events = program.events ?? [];
  const rotation = program.rotation;

  const setProgram = (next: CollectionProgramConfig) => {
    const cleaned: CollectionProgramConfig = {};
    if (next.rotation && next.rotation.themes.length > 0) {
      cleaned.rotation = next.rotation;
    }
    if (next.events && next.events.length > 0) cleaned.events = next.events;
    setFieldValue('program', cleaned);
  };

  const setEvent = (index: number, patch: Partial<ProgramEvent>) =>
    setProgram({
      ...program,
      events: events.map((e, i) => (i === index ? { ...e, ...patch } : e)),
    });

  return (
    <div className="mt-4 space-y-4">
      <div>
        <label htmlFor="randomTheme" className="text-label">
          Theme
        </label>
        {tagPicker ? (
          <div className="mt-1">
            <TagPicker
              tags={(values.randomTheme ?? '')
                .split(/[,;|]/)
                .map((t) => t.trim())
                .filter(Boolean)}
              onChange={(tags) => setFieldValue('randomTheme', tags.join(', '))}
            />
          </div>
        ) : (
          <>
            <div className="form-input-field mt-1">
              <Field
                type="text"
                id="randomTheme"
                name="randomTheme"
                placeholder="cozy, urban loneliness"
                onChange={handleChange}
              />
            </div>
            <div className="label-tip">Tags, comma separated.</div>
          </>
        )}
      </div>

      <div>
        <label htmlFor="programRotation" className="text-label">
          Rotate themes
        </label>
        <div className="mt-1 flex items-start gap-3">
          {tagPicker ? (
            <div className="min-w-0 flex-1">
              <TagPicker
                tags={rotation?.themes ?? []}
                placeholder="Add theme"
                onChange={(themes) =>
                  setProgram({
                    ...program,
                    rotation: {
                      everyDays: rotation?.everyDays ?? 7,
                      anchor: rotation?.anchor,
                      shuffle: rotation?.shuffle,
                      themes,
                    },
                  })
                }
              />
            </div>
          ) : (
            <textarea
              id="programRotation"
              rows={3}
              className="flex-1 rounded-md border border-gray-500 bg-gray-700 px-3 py-2 text-sm text-white"
              placeholder={'drama\nthriller\ncomedy'}
              value={(rotation?.themes ?? []).join('\n')}
              onChange={(e) =>
                setProgram({
                  ...program,
                  rotation: {
                    everyDays: rotation?.everyDays ?? 7,
                    anchor: rotation?.anchor,
                    shuffle: rotation?.shuffle,
                    themes: e.target.value.split('\n'),
                  },
                })
              }
              onBlur={() =>
                rotation &&
                setProgram({
                  ...program,
                  rotation: {
                    ...rotation,
                    themes: rotation.themes
                      .map((t) => t.trim())
                      .filter(Boolean),
                  },
                })
              }
            />
          )}
          <div className="flex items-center gap-2 whitespace-nowrap text-sm text-gray-300">
            every
            <input
              type="number"
              min={1}
              aria-label="Days per theme"
              className="w-16 rounded-md border border-gray-500 bg-gray-700 px-2 py-1 text-white"
              value={rotation?.everyDays ?? 7}
              onChange={(e) =>
                setProgram({
                  ...program,
                  rotation: {
                    themes: rotation?.themes ?? [],
                    anchor: rotation?.anchor,
                    shuffle: rotation?.shuffle,
                    everyDays: Math.max(1, Number(e.target.value) || 1),
                  },
                })
              }
            />
            days
          </div>
        </div>
        <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            className="rounded border-gray-500 bg-gray-700"
            checked={rotation?.shuffle ?? false}
            onChange={(e) =>
              setProgram({
                ...program,
                rotation: {
                  themes: rotation?.themes ?? [],
                  everyDays: rotation?.everyDays ?? 7,
                  anchor: rotation?.anchor,
                  shuffle: e.target.checked || undefined,
                },
              })
            }
          />
          Shuffle
        </label>
      </div>

      {!hideEvents && (
        <div>
          <div className="text-label">Events</div>
          <div className="mt-1 space-y-2">
            {events.map((event, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <input
                  aria-label="Event name"
                  className="w-32 rounded-md border border-gray-500 bg-gray-700 px-2 py-1 text-sm text-white"
                  value={event.name}
                  placeholder="Name"
                  onChange={(e) => setEvent(i, { name: e.target.value })}
                />
                {(['start', 'end'] as const).map((key) => (
                  <input
                    key={key}
                    aria-label={key === 'start' ? 'From' : 'To'}
                    className={`w-28 rounded-md border bg-gray-700 px-2 py-1 text-sm text-white ${
                      event[key] && !isValidDay(event[key])
                        ? 'border-red-500'
                        : 'border-gray-500'
                    }`}
                    value={event[key]}
                    placeholder={key === 'start' ? '24-12' : 'easter+1'}
                    onChange={(e) => setEvent(i, { [key]: e.target.value })}
                  />
                ))}
                <input
                  aria-label="Event theme"
                  className="min-w-[10rem] flex-1 rounded-md border border-gray-500 bg-gray-700 px-2 py-1 text-sm text-white"
                  value={event.theme}
                  placeholder="Theme"
                  onChange={(e) => setEvent(i, { theme: e.target.value })}
                />
                <button
                  type="button"
                  aria-label="Remove event"
                  className="text-gray-400 hover:text-red-400"
                  onClick={() =>
                    setProgram({
                      ...program,
                      events: events.filter((_, j) => j !== i),
                    })
                  }
                >
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>
            ))}
            <select
              aria-label="Add event"
              className="rounded-md border border-gray-500 bg-gray-700 px-2 py-1 text-sm text-white"
              value=""
              onChange={(e) => {
                const preset =
                  e.target.value === 'custom'
                    ? { name: '', start: '', end: '', theme: '' }
                    : PRESETS.find((p) => p.name === e.target.value);
                if (preset) {
                  setProgram({
                    ...program,
                    events: [...events, { ...preset }],
                  });
                }
              }}
            >
              <option value="">+ Add event</option>
              {PRESETS.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                </option>
              ))}
              <option value="custom">Custom</option>
            </select>
          </div>
          <div className="label-tip">
            Days: 24-12, easter, pentecost, advent1, thanksgiving, with +N or
            -N.
          </div>
        </div>
      )}
    </div>
  );
};

export default ProgramSection;
