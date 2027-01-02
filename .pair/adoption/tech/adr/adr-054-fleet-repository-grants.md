# ADR-054: Fleet repository grants

## Status

Accepted

## Date

2027-01-02

## Context

[Hosted sign-in](adr-053-fleet-hosted-access.md) identifies a GitHub account. [Story #893](https://github.com/foomakers/pair/issues/893) lets teams share telemetry while limiting transcript and command access.

## Options Considered

Session-scoped permissions save a database read but can outlive revocation. A single repository role would bundle actions that operators need to assign independently.

## Decision

The hub reads grants from Postgres using the authenticated GitHub ID and the runner's exact `owner/name` key. Hosted access defaults to denied. Repository reads require `view`, and logs also require `transcript`. Control, launch and approval each have a separate grant. Local operators have all except approval.

The first hosted account becomes administrator. Existing installations use the lowest user ID during migration. Administrators can discover repository keys for assignment. Reading runs still requires a grant. Serialize role changes to preserve at least one administrator. Commit each change with its append-only audit entry.

## Consequences

### Benefits

An active session sees changes on its next request. Login changes preserve grants because the account ID stays the same.

### Trade-offs and Limitations

Operators must restrict initial sign-in to a trusted administrator and check the earliest account before upgrading. A different repository key requires new grants. A reused key retains its previous grants.

## Adoption Impact

[Architecture](../architecture.md#workflow-execution) records the hub's authorization and audit responsibilities.
