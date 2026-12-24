# ADR-047: Fleet enrollment with a one-time code

## Status

Accepted

## Date

2026-12-24

## Context

The [Fleet hub](adr-046-fleet-hub-node-http-postgres.md) authenticates runners by credential but had no way to issue or revoke one. The hub has no login, and machines can be remote. [Story #883](https://github.com/foomakers/pair/issues/883)

## Options Considered

- **Static secret shared by all machines**: no enrollment step, but every machine holds the same secret and revoking one revokes all.
- **Credential created on the hub and copied to the machine**: one secret per machine, but the long-lived secret travels through chat or a terminal.
- **One-time code exchanged for a credential**: only a short-lived code is copied. The credential goes directly from the hub to the machine.

## Decision

A one-time code is exchanged for a revocable credential per machine user.

- **Code.** `POST /v1/enroll-codes` answers loopback clients only, with the same check as reads. A code has 8 characters from a 32-symbol alphabet, works once and expires after 10 minutes. That is 2^40 values, so refusals can say whether a code is expired, used or unknown without helping a guesser.
- **Exchange.** `POST /v1/enroll` takes the code as a bearer token, like the initial access token of [RFC 7591](https://www.rfc-editor.org/rfc/rfc7591#section-3), so it needs no request body. The hub consumes the code and creates the runner in one transaction.
- **Credential.** 32 random bytes with no expiry. The hub assigns the `runnerId`. Codes and credentials are stored as SHA-256 hashes.
- **Revocation.** `DELETE /v1/runners/self` revokes the calling runner. The row stays, because events and runs refer to it.
- **Machine.** `~/.pair/fleet/connection.json` holds the hub URL, `runnerId` and credential, with mode 0600 in a 0700 directory. The command fails if those modes cannot be set. `.pair/fleet/` in a repository holds settings only and is ignored by git.
- **Transport.** The CLI requires HTTPS except to a loopback host and does not follow redirects.
- **Exposure.** The TLS proxy exposes `POST /v1/enroll` and `DELETE /v1/runners/self` beside `POST /v1/events`. This extends the Network rule of ADR-046.

## Consequences

- Creating a code needs access to the hub machine until login exists.
- `fleet leave` deletes the file even when the hub is unreachable. The credential then stays valid until an operator revokes the runner in the database. A web action follows in [#912](https://github.com/foomakers/pair/issues/912).
- File systems without POSIX modes, such as those on Windows, cannot hold a connection.

## Adoption Impact

- [Architecture](../architecture.md#workflow-execution): enrollment and exposed routes.
