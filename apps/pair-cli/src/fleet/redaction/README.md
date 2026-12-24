# Fleet runner redaction

See the [Fleet Reference](../../../../website/content/docs/reference/fleet.mdx#runner-side-redaction) for the built-in patterns, configuration format and data boundaries.

Load applicable project patterns with `loadProjectPatterns(repoRoot)`. Call `sanitize(event, patterns)` on the local event before appending. Append the `event` from an accepted result. A discarded result contributes one to the caller's discard count. The sanitizer preserves supplied outbox identity fields and leaves missing ones for the outbox to assign.

For log streams, redact complete buffered lines before splitting the redacted output into chunks.
