# ADR-053: GitHub sign-in for hosted Fleet

## Status

Accepted

## Date

2027-01-02

## Context

[Story #892](https://github.com/foomakers/pair/issues/892) adds browser identity to the shared hub. The [static export](adr-052-fleet-ui-static-export.md) has no application server. The [hub](adr-046-fleet-hub-node-http-postgres.md) owns the API and runner credentials.

## Options Considered

Next.js middleware would require another server. A browser-only login would leave direct API calls unprotected.

## Decision

Keep both modes bound to 127.0.0.1. Local mode retains the loopback checks and offline snapshots. Hosted mode uses a TLS proxy and a configured HTTPS origin for GitHub OAuth callbacks and POST origin checks. The hub authenticates operators centrally. Runner credentials remain separate.

Use GitHub OAuth with read:user and a random state. Store a hash of the opaque session ID and an AES-256-GCM encrypted token in Postgres. Keep the key outside the database. Sessions last eight hours by default.

## Consequences

Rechecking identity with GitHub detects revoked tokens and adds a network dependency. Hosted sessions have no offline data access. Identity alone grants no repository access. [Story #893](https://github.com/foomakers/pair/issues/893) supplies repository permissions.

## Adoption Impact

[Architecture](../architecture.md#workflow-execution) distinguishes local and hosted access.
