# Website language routing and fallback

## Status

Accepted for [#825](https://github.com/foomakers/pair/issues/825).

## Context

Pair's landing page and documentation need five languages. The English docs already have public URLs, release checks and plain-text exports for assistants.

## Decision

Serve English at the current URLs. Prefix Italian, Spanish, French and German URLs with `/it`, `/es`, `/fr` and `/de`. Keep the same docs slugs so readers can switch languages while staying on the same page. Fumadocs serves English content at the selected locale URL when a translation is missing. The page labels that fallback.

Keep English sources in `apps/website/content/docs` and localized sources in `apps/website/content/translations`. The website loader combines them for browsing and search. English sources continue to feed `llms.txt` and `llms-full.txt`.

## Consequences

The first release translates the landing page, docs home, quickstart and release notes. Additional pages can be translated independently. Release checks cover locale switching, translated search and the English fallback.
