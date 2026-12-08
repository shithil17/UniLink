import { SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { OptionSelect } from "@/components/courses/OptionSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { activeFilterCount, CATEGORY_OPTIONS, type FeedSearch, TYPE_LABELS } from "@/lib/lostFound";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { dhakaToday } from "../../../shared/calendar";
import {
  LOST_FOUND_KEYWORD_MAX_LENGTH,
  LOST_FOUND_PLACE_MAX_LENGTH,
  lostFoundCategory,
  lostFoundType,
} from "../../../shared/schemas/lostFound";

const ANY = "any";
const categoryOptions = [{ value: ANY, label: "Any category" }, ...CATEGORY_OPTIONS];

/**
 * The feed's filters, all held in the URL by the parent: Lost/Found tabs, a keyword box, and a
 * Filters panel with category, place and date. Typing waits a beat before it changes the URL. The
 * panel opens by itself when one of its filters is already set.
 */
export function FeedFilters({
  search,
  onChange,
}: {
  search: FeedSearch;
  onChange: (patch: Partial<FeedSearch>) => void;
}) {
  const [open, setOpen] = useState(() =>
    [search.category, search.place, search.date].some(Boolean),
  );
  const [q, setQ] = useState(search.q ?? "");
  const [place, setPlace] = useState(search.place ?? "");
  const debouncedQ = useDebouncedValue(q);
  const debouncedPlace = useDebouncedValue(place);
  const latest = useRef({ search, onChange });
  useEffect(() => {
    latest.current = { search, onChange };
  });

  useEffect(() => {
    const next = debouncedQ.trim() || undefined;
    if (next !== latest.current.search.q) latest.current.onChange({ q: next });
  }, [debouncedQ]);
  useEffect(() => {
    const next = debouncedPlace.trim() || undefined;
    if (next !== latest.current.search.place) latest.current.onChange({ place: next });
  }, [debouncedPlace]);

  const extra = activeFilterCount({ ...search, q: undefined });
  const any = activeFilterCount(search) > 0 || search.type !== undefined;

  return (
    <div className="space-y-3">
      <Tabs
        value={search.type ?? ANY}
        onValueChange={(value) =>
          onChange({ type: value === ANY ? undefined : lostFoundType.parse(value) })
        }
      >
        <TabsList aria-label="Lost or found" className="w-full sm:w-80">
          <TabsTrigger value={ANY}>All</TabsTrigger>
          <TabsTrigger value="lost">{TYPE_LABELS.lost}</TabsTrigger>
          <TabsTrigger value="found">{TYPE_LABELS.found}</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon
            aria-hidden
            strokeWidth={1.75}
            className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-faint"
          />
          <Input
            type="search"
            aria-label="Search by keyword"
            placeholder="Search posts"
            maxLength={LOST_FOUND_KEYWORD_MAX_LENGTH}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-10"
          />
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          aria-expanded={open}
          aria-controls="lostfound-filters"
          onClick={() => setOpen(!open)}
        >
          <SlidersHorizontalIcon aria-hidden strokeWidth={1.75} />
          Filters
          {extra > 0 ? (
            <Badge variant="count">
              <span aria-hidden>{extra}</span>
              <span className="sr-only">{extra} set</span>
            </Badge>
          ) : null}
        </Button>
      </div>
      {open ? (
        <div
          id="lostfound-filters"
          className="grid gap-3 rounded-panel bg-surface p-4 sm:grid-cols-2"
        >
          <Field>
            <FieldLabel htmlFor="filter-category">Category</FieldLabel>
            <OptionSelect
              id="filter-category"
              value={search.category ?? ANY}
              options={categoryOptions}
              onChange={(v) =>
                onChange({ category: v === ANY ? undefined : lostFoundCategory.parse(v) })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="filter-place">Place</FieldLabel>
            <Input
              id="filter-place"
              placeholder="Library, cafeteria"
              maxLength={LOST_FOUND_PLACE_MAX_LENGTH}
              value={place}
              onChange={(e) => setPlace(e.target.value)}
            />
          </Field>
          <Field className="sm:col-span-2">
            <FieldLabel htmlFor="filter-date">Date</FieldLabel>
            <DateField
              id="filter-date"
              label="Date lost or found"
              placeholder="Any date"
              clearable
              max={dhakaToday()}
              value={search.date ?? ""}
              onChange={(v) => onChange({ date: v || undefined })}
            />
          </Field>
        </div>
      ) : null}
      {/* Fixed 16px anchor: the Clear button overlays the gap above the list, so it never moves content. */}
      <div className="relative h-4">
        {any ? (
          <Button
            variant="ghost"
            size="sm"
            className="absolute top-0 -left-2 h-7 min-h-7 gap-1 px-2 text-[13px]"
            onClick={() => {
              setQ("");
              setPlace("");
              onChange({
                type: undefined,
                category: undefined,
                place: undefined,
                date: undefined,
                q: undefined,
              });
            }}
          >
            <XIcon aria-hidden strokeWidth={1.75} />
            Clear filters
          </Button>
        ) : null}
      </div>
    </div>
  );
}
