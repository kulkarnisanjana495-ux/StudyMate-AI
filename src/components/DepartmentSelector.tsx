import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, ChevronDown, Search, X } from 'lucide-react';
import {
  DEPARTMENT_CATALOG,
  OTHER_DEPARTMENT_ID,
  OTHER_DEPARTMENT_LABEL,
  filterDepartments,
  findDepartmentCatalogMatch,
  type DepartmentCatalogItem,
} from '../constants/departments';

export interface DepartmentSelectorProps {
  value: string;
  onChange: (departmentName: string, isCustom: boolean) => void;
  label?: string;
  required?: boolean;
  disabled?: boolean;
  placeholder?: string;
  customPlaceholder?: string;
  helperText?: string;
  error?: string;
  isCustomSelected?: boolean;
}

export const DepartmentSelector: React.FC<DepartmentSelectorProps> = ({
  value,
  onChange,
  label = 'Department',
  required = false,
  disabled = false,
  placeholder = 'Search or select your department',
  customPlaceholder = 'Enter your department name',
  helperText,
  error,
  isCustomSelected: externalCustomSelected,
}) => {
  const idPrefix = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const matchedPreset = useMemo(() => findDepartmentCatalogMatch(value), [value]);
  const [internalCustomMode, setInternalCustomMode] = useState(
    () => Boolean(value.trim() && !findDepartmentCatalogMatch(value))
  );

  const isCustomMode =
    externalCustomSelected !== undefined
      ? externalCustomSelected
      : internalCustomMode;

  useEffect(() => {
    if (externalCustomSelected !== undefined) return;
    if (value.trim() && !matchedPreset) {
      setInternalCustomMode(true);
    } else if (matchedPreset) {
      setInternalCustomMode(false);
    }
  }, [value, matchedPreset, externalCustomSelected]);

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const filteredOptions = useMemo(() => filterDepartments(searchQuery), [searchQuery]);
  const totalSelectableCount = filteredOptions.length + 1; // +1 for Other / Custom Department

  useEffect(() => {
    setHighlightedIndex(0);
  }, [searchQuery, isOpen]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      const timer = window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 30);
      return () => window.clearTimeout(timer);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !listRef.current) return;
    const buttons = listRef.current.querySelectorAll('button[data-dept-option="true"]');
    const active = buttons[highlightedIndex] as HTMLElement | undefined;
    active?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex, isOpen]);

  const selectPreset = (dept: DepartmentCatalogItem) => {
    setInternalCustomMode(false);
    onChange(dept.name, false);
    setIsOpen(false);
    setSearchQuery('');
  };

  const selectOther = () => {
    setInternalCustomMode(true);
    if (matchedPreset || !value.trim()) {
      onChange('', true);
    } else {
      onChange(value, true);
    }
    setIsOpen(false);
    setSearchQuery('');
  };

  const clearSelection = (event: React.MouseEvent) => {
    event.stopPropagation();
    setInternalCustomMode(false);
    onChange('', false);
    setSearchQuery('');
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (!isOpen) {
      if (event.key === 'Enter' || event.key === 'ArrowDown' || event.key === ' ') {
        event.preventDefault();
        if (!disabled) setIsOpen(true);
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev + 1 < totalSelectableCount ? prev + 1 : prev));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (highlightedIndex < filteredOptions.length) {
        selectPreset(filteredOptions[highlightedIndex]);
      } else {
        selectOther();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setIsOpen(false);
    }
  };

  const displayLabel = isCustomMode
    ? OTHER_DEPARTMENT_LABEL
    : matchedPreset?.name || value || '';

  return (
    <div className="space-y-2" ref={containerRef}>
      <label
        htmlFor={`${idPrefix}-trigger`}
        className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
      >
        {label} {required && <span className="text-rose-500">*</span>}
      </label>

      <div className="relative">
        <button
          id={`${idPrefix}-trigger`}
          type="button"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={`${idPrefix}-listbox`}
          disabled={disabled}
          onClick={() => !disabled && setIsOpen((prev) => !prev)}
          onKeyDown={handleKeyDown}
          className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors focus:outline-none focus:ring-2 ${
            disabled
              ? 'cursor-not-allowed border-slate-200 bg-slate-100 opacity-60 dark:border-slate-800 dark:bg-slate-800/60'
              : isOpen
                ? 'border-indigo-500 bg-white ring-2 ring-indigo-500/20 dark:bg-slate-900'
                : error
                  ? 'border-rose-400 bg-white focus:border-rose-500 focus:ring-rose-500/20 dark:border-rose-600 dark:bg-slate-900'
                  : 'border-slate-200 bg-white hover:border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-900 dark:hover:border-slate-600'
          }`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            <BookOpen className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span
              className={`truncate ${
                displayLabel
                  ? 'text-slate-900 dark:text-slate-100 font-medium'
                  : 'text-slate-400 dark:text-slate-500'
              }`}
            >
              {displayLabel || placeholder}
            </span>
          </span>

          <span className="flex shrink-0 items-center gap-1.5">
            {(displayLabel || isCustomMode) && !disabled && (
              <span
                role="button"
                tabIndex={-1}
                aria-label="Clear department selection"
                onClick={clearSelection}
                className="rounded-md p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            <ChevronDown
              className={`h-4 w-4 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </span>
        </button>

        {isOpen && !disabled && (
          <div
            className="absolute z-50 mt-1.5 w-full rounded-2xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900"
            onKeyDown={handleKeyDown}
          >
            <div className="relative mb-2">
              <Search
                className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={placeholder}
                aria-label={placeholder}
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:placeholder:text-slate-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear department search"
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            <div
              ref={listRef}
              id={`${idPrefix}-listbox`}
              role="listbox"
              aria-label="Department options"
              className="max-h-60 space-y-0.5 overflow-y-auto"
            >
              {filteredOptions.map((dept, index) => {
                const selected = !isCustomMode && matchedPreset?.id === dept.id;
                const highlighted = highlightedIndex === index;
                return (
                  <button
                    key={dept.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-dept-option="true"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => selectPreset(dept)}
                    onMouseEnter={() => setHighlightedIndex(index)}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                      selected
                        ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : highlighted
                          ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                          : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span className="truncate">{dept.name}</span>
                    {selected && (
                      <Check
                        className="ml-2 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}

              {filteredOptions.length === 0 && (
                <p className="px-3 py-2 text-center text-xs text-slate-500 dark:text-slate-400">
                  No matching standard departments found ({DEPARTMENT_CATALOG.length} available). Select below to enter a custom department.
                </p>
              )}

              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

              <button
                key={OTHER_DEPARTMENT_ID}
                type="button"
                role="option"
                aria-selected={isCustomMode}
                data-dept-option="true"
                onMouseDown={(e) => e.preventDefault()}
                onClick={selectOther}
                onMouseEnter={() => setHighlightedIndex(filteredOptions.length)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  isCustomMode
                    ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                    : highlightedIndex === filteredOptions.length
                      ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-white'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
                }`}
              >
                <span>{OTHER_DEPARTMENT_LABEL}</span>
                {isCustomMode && (
                  <Check
                    className="ml-2 h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {isCustomMode && (
        <div className="pt-1">
          <label
            htmlFor={`${idPrefix}-custom`}
            className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Custom Department Name {required && <span className="text-rose-500">*</span>}
          </label>
          <input
            id={`${idPrefix}-custom`}
            type="text"
            value={value}
            onChange={(event) => onChange(event.target.value, true)}
            disabled={disabled}
            required={required}
            maxLength={100}
            placeholder={customPlaceholder}
            className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-500"
          />
        </div>
      )}

      {error && <p className="text-xs font-medium text-rose-500">{error}</p>}
      {!error && helperText && (
        <p className="text-xs text-slate-500 dark:text-slate-400">{helperText}</p>
      )}
    </div>
  );
};
