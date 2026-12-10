# Decision: a changeset is added when a release is scheduled, not on every user-facing PR

## Date

2026-08-20

## Status

Superseded by [2026-10-14-release-is-dispatched-with-a-changeset-per-pr.md](2026-10-14-release-is-dispatched-with-a-changeset-per-pr.md)

## Category

Convention Adoption

## Decision

A changeset was added by the release author when a release was scheduled, not with the PR changing behaviour; nothing under `.changeset/` sat on `main` between releases.
