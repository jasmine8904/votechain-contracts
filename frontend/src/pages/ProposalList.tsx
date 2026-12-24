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

import React, { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import TagFilter from "../components/TagFilter";

const TAGS_QUERY_PARAM = "tags";

function parseTags(raw: string | null): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

export default function ProposalList() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();

  const selectedTags = useMemo(
    () => parseTags(searchParams.get(TAGS_QUERY_PARAM)),
    [searchParams]
  );

  const handleTagsChange = useCallback(
    (tags: string[]) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          const cleaned = tags.map((tag) => tag.trim()).filter(Boolean);
          if (cleaned.length > 0) {
            next.set(TAGS_QUERY_PARAM, cleaned.join(","));
          } else {
            next.delete(TAGS_QUERY_PARAM);
          }
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const handleClearAll = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(TAGS_QUERY_PARAM);
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams]);

  return (
    <div>
      <h1>{t("proposal.listTitle")}</h1>
      <TagFilter
        selectedTags={selectedTags}
        onChange={handleTagsChange}
        onClearAll={handleClearAll}
      />
    </div>
  );
}