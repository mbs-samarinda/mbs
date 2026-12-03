import { Button } from "@mbs/ui/components/button";
import { Calendar } from "@mbs/ui/components/calendar";
import { Input } from "@mbs/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@mbs/ui/components/popover";
import { CalendarIcon } from "lucide-react";
import { useState } from "react";

/** A Samarinda day picked on a calendar, and a clock time typed beside it. */
export function DateTime({
  label,
  hint,
  error,
  earliestDay,
  value,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  earliestDay?: string | undefined;
  value: { day: string; time: string };
  onChange: (value: { day: string; time: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const selected = localDay(value.day);
  const earliest = earliestDay === undefined ? undefined : localDay(earliestDay);
  return (
    <div className="grid min-w-0 content-start gap-1.5 text-sm">
      <span className="font-medium">{label}</span>
      <div className="flex gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                aria-label={`${label}, tanggal`}
                aria-invalid={error ? true : undefined}
                className="min-w-0 flex-1 justify-start font-normal"
              />
            }
          >
            <CalendarIcon aria-hidden className="text-muted-foreground" />
            <span className="truncate">
              {selected ? dayFormat.format(selected) : "Pilih tanggal"}
            </span>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-0">
            <Calendar
              mode="single"
              {...(selected ? { selected, defaultMonth: selected } : {})}
              weekStartsOn={1}
              {...(earliest ? { disabled: { before: earliest } } : {})}
              formatters={CALENDAR_WORDS}
              labels={CALENDAR_LABELS}
              onSelect={(day) => {
                if (!day) return;
                onChange({
                  ...value,
                  day: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
                });
                setOpen(false);
              }}
            />
          </PopoverContent>
        </Popover>
        <Input
          value={value.time}
          onChange={(event) => onChange({ ...value, time: event.target.value })}
          aria-label={`${label}, jam`}
          aria-invalid={error ? true : undefined}
          inputMode="numeric"
          placeholder="08.00"
          className="w-20 tabular-nums"
        />
      </div>
      {error ? (
        <span className="text-xs text-pretty text-destructive">{error}</span>
      ) : (
        hint && <span className="text-xs text-pretty text-muted-foreground">{hint}</span>
      )}
    </div>
  );
}

function localDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return year && month && date ? new Date(year, month - 1, date) : undefined;
}

const pad = (number: number) => String(number).padStart(2, "0");

const dayFormat = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const monthFormat = new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric" });
const weekdayFormat = new Intl.DateTimeFormat("id-ID", { weekday: "short" });
const CALENDAR_WORDS = {
  formatCaption: (month: Date) => monthFormat.format(month),
  formatWeekdayName: (weekday: Date) => weekdayFormat.format(weekday),
};
const CALENDAR_LABELS = {
  labelNext: () => "Bulan berikutnya",
  labelPrevious: () => "Bulan sebelumnya",
  labelDayButton: (day: Date, modifiers: { selected?: boolean }) =>
    `${dayFormat.format(day)}${modifiers.selected ? ", dipilih" : ""}`,
};
