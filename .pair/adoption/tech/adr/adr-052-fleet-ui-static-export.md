# ADR-052: Serve the Fleet static export from the CLI

## Status

Accepted

## Date

2027-01-01

## Context

[Story #887](https://github.com/foomakers/pair/issues/887) gives operators a local browser view of the Fleet hub. The [hub](adr-046-fleet-hub-node-http-postgres.md) already serves read-only data over HTTP. The browser application needs React and the brand kit. CLI users should be able to open it after starting the hub.

## Options Considered

- A separate Next.js server supports server rendering but adds a runtime dependency, a listening port and a second process for operators to manage.
- A static export keeps the existing origin and access checks. It requires a UI build before packaging the CLI and browser-side requests for live data.

## Decision

Build `apps/fleet-ui` with Next.js 15, React 19 and `@pair/brand`. Its private workspace isolates the browser compiler and dependency graph from the CLI. The CLI consumes the exported files at build time and retains ownership of the Fleet protocol and API. This distinct consumer justifies the workspace under [ADR-014](adr-014-tool-package-boundary-by-bounded-context.md).

Turbo builds the export before the CLI. Both npm and manual distributions include the files alongside the server. The existing HTTP server serves the page and its static assets through the same loopback guard as operator reads. The browser requests current data from the same origin under `/v1`.

The export generates a service worker for each build. It caches the page and its hashed scripts and styles on the same origin. It serves these files only on network failure. API requests bypass the worker so the UI can report an unreachable hub and show the age of the last saved snapshot.

## Consequences

### Benefits

Operators use one command and one port. The installed CLI needs no Next.js runtime.

### Trade-offs and Limitations

UI changes require rebuilding the CLI assets. The CLI distribution grows by the size of the export. Views that require fresh data must fetch it at runtime.

Offline reload needs a previous visit on the same origin, service worker support and retained browser storage.

## Adoption Impact

- [Architecture](../architecture.md) records how the hub serves the UI.
- [Tech stack](../tech-stack.md) extends Next.js adoption to the static Fleet build.
