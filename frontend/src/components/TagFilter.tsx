// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * TagFilter — accessible tag-based proposal filter bar (issue #102, #691).
 *
 * Renders a row of clickable tag buttons for each predefined taxonomy tag.
 * Multiple tags may be selected at once; each active tag is highlighted and
 * its button reports `aria-pressed="true"`. Clicking an active tag removes it
 * from the selection. A "Clear all" button resets the selection.
 *
 * Usage:
 *   <TagFilter selectedTags={tags} onTagsChange={setTags} />
 */

import { useTranslation } from "react-i18next";

/** Predefined tag taxonomy — must stay in sync with docs/tags-taxonomy.md and
 *  the PREDEFINED_TAGS constant in backend/src/routes/proposals.ts. */
const PREDEFINED_TAGS = [
  "treasury",
  "technical",
  "community",
  "security",
  "emergency",
  "meta",
  "protocol",
  "grants",
] as const;

export type PredefinedTag = (typeof PREDEFINED_TAGS)[number];

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface TagFilterProps {
  /** The currently selected tags. An empty array means no tag filter is active. */
  selectedTags: string[];
  /** Callback invoked when the user toggles a tag or clears the selection. */
  onTagsChange: (tags: string[]) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Renders a labelled group of tag filter buttons.
 *
 * Accessibility:
 * - The button group has `role="group"` and a visible/accessible label via
 *   `aria-label` sourced from i18next so it can be localised.
 * - Each button has `aria-pressed` set to reflect the active state.
 * - The clear-all button is disabled when no tags are selected.
 */
export function TagFilter({ selectedTags, onTagsChange }: TagFilterProps) {
  const { t } = useTranslation();

  function handleTagClick(tag: string) {
    // Toggle: clicking an active tag removes it; otherwise add it.
    if (selectedTags.includes(tag)) {
      onTagsChange(selectedTags.filter((selected) => selected !== tag));
    } else {
      onTagsChange([...selectedTags, tag]);
    }
  }

  function handleClearAll() {
    onTagsChange([]);
  }

  return (
    <div
      role="group"
      aria-label={t("Tags")}
      className="tag-filter"
    >
      <span className="tag-filter__label" aria-hidden="true">
        {t("Tags")}
      </span>

      {PREDEFINED_TAGS.map((tag) => {
        const isActive = selectedTags.includes(tag);
        return (
          <button
            key={tag}
            type="button"
            onClick={() => handleTagClick(tag)}
            aria-pressed={isActive}
            className={`tag-filter__button${isActive ? " tag-filter--active" : ""}`}
          >
            {tag}
          </button>
        );
      })}

      <button
        type="button"
        onClick={handleClearAll}
        disabled={selectedTags.length === 0}
        className="tag-filter__clear"
      >
        {t("Clear all")}
      </button>
    </div>
  );
}

export default TagFilter;