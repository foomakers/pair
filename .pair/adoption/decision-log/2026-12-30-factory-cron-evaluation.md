# Decision for factory cron evaluation

## Date

2026-12-30

## Status

Active

## Category

Tooling Preference

## Context

[#928](https://github.com/foomakers/pair/issues/928) needs the latest and next occurrence of a five-field cron schedule in local time or an IANA timezone.

## Decision

Pin [Croner](https://github.com/hexagon/croner) 11.1.0 in `@pair/workflows`. Use its occurrence queries without a timer callback. It has no runtime dependencies and supports the project's Node versions. For a fixed time during daylight saving changes, the spring gap moves the occurrence to the first valid instant and the fall overlap uses the first occurrence.

## Alternatives considered

Cron Parser 5.12.1 returned different spring-gap occurrences when searching forward and backward. Maintaining local calendar rules in pair would duplicate timezone handling.
