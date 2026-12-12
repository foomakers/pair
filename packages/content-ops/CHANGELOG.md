# @pair/content-ops

## 0.6.0-pre.3

### Minor Changes

- [`3337880`](https://github.com/foomakers/pair/commit/33378806b960855cd2f19e45b07df0c485818b5b) - `FileSystemService` gains `appendFile` and the sync primitives migrated code needs (+ in-memory double). Ordinary `fs` use in pair-cli, website, dev-tools and knowledge-hub tools now goes through it. New root gate `direct-fs:check`: every direct `fs` dependency needs an exact-path reasoned-exception entry in `docs/engineering/direct-fs-inventory.json`; unlisted, stale, unresolved or `deferred-migration` entries fail.

### Patch Changes

- [`7c0ed20`](https://github.com/foomakers/pair/commit/7c0ed2063de43270c8175c722a55378bdf040e6b) Thanks [@rucka](https://github.com/rucka)! - Workflow profiles now resolve per-stage engines, models, effort and context across `pair run` and in-session skills. `run.defaults` and `run.agents` provide general and per-engine defaults beneath profile settings; runner commands and arguments are passed literally.

  Default profiles may be selected per execution engine. Host-gap remedies preserve the selected profile and compatible engine settings.

  Fresh dataset installs include six Claude/Codex profiles and seed per-engine medium defaults. Existing project config and customized profiles are preserved on install/update.

- [#794](https://github.com/foomakers/pair/pull/794) [`c48707b`](https://github.com/foomakers/pair/commit/c48707b58a3c53176e0a4cf2698f7980a16e6274) Thanks [@rucka](https://github.com/rucka)! - Skill evals (`*.eval.*`) are excluded from packaging via the registry `exclude` glob; oxlint rejects evals/tests outside the skill folder ([#792](https://github.com/foomakers/pair/issues/792)).

## 0.5.2

## 0.5.1

## 0.4.3

## 0.4.2

## 0.4.1

## 0.4.0

## 0.3.0

### Minor Changes

- ba651dd: Prepare release `0.3.0`.

  Highlights:
  - Install KB from URL, local ZIP, or local directory with resume support,
    progress reporting, and SHA256 validation.
  - Add `pair package` command to create validated KB ZIP packages with manifest
    and checksum generation for distribution.
  - Introduce `pair update-link` command to validate and convert KB links
    (relative/absolute) and provide CI-friendly dry-run and verbose modes.
  - Separate KB dataset release workflow and auto-download/cache manager
    for runtime KB consumption.
  - Multiple UX and reliability improvements: retry logic, TTY detection,
    streaming downloads, and improved error messages.
  - Minor fixes.

  This release is backward compatible and focuses on KB distribution and
  packaging features for adopters and teams managing private KBs.

## 0.2.0

### Minor Changes

- # Release v0.2.0 - Enhanced CLI Distribution & Documentation

  ## 🚀 New Features

  ### GitHub Packages Publishing Support (#20)
  - **CLI Distribution**: Added automated publishing to GitHub Packages registry
  - **Release Automation**: Complete CI/CD pipeline for packaging and publishing
  - **Package Validation**: Comprehensive smoke testing for published artifacts
  - **Token Authentication**: Proper GitHub Packages authentication and permissions

  ### Enhanced Knowledge Hub Organization (#35)
  - **3-Level Guidelines Structure**: Reorganized guidelines into infrastructure, quality-assurance, technical-standards, and user-experience
  - **Comprehensive Documentation**: Added detailed guidance across all technical areas
  - **Improved Navigation**: Updated internal links and documentation structure
  - **Quality Assurance**: Added PR QA checklist and audit reports

  ## 📚 Documentation & Support (#24)

  ### Complete Support Infrastructure
  - **Installation FAQ**: Categorized troubleshooting for common installation issues
  - **Support Documentation**: Clear escalation paths and contact information
  - **Diagnostic Tools**: Automated environment diagnostic script (`scripts/diagnose-install.sh`)
  - **Platform Coverage**: Comprehensive guidance for macOS/Linux/Windows permission issues
  - **Environment Management**: Support for nvm/volta Node version conflicts
  - **Network Issues**: Offline and network-restricted installation options

  ### Enhanced CLI Documentation
  - **Updated README**: Added comprehensive Support & FAQ sections
  - **Getting Started**: Improved documentation and links in root README
  - **Link Validation**: Extended CI workflow for documentation link checking

  ## 🔧 Technical Improvements

  ### CLI Enhancements
  - **Diagnostic Logging**: Added `PAIR_DIAG` environment variable for troubleshooting
  - **Release Detection**: Improved knowledge-hub dataset path resolution
  - **Error Handling**: Better error messages and diagnostics
  - **Configuration**: Enhanced config validation and loading

  ### Development Workflow
  - **Automated Publishing**: GitHub Packages integration in release workflow
  - **Quality Gates**: Comprehensive testing and validation pipeline
  - **Artifact Verification**: Smoke testing for both manual and npm artifacts

  ## 🏗️ Infrastructure

  ### Package Management
  - **Registry Configuration**: Added GitHub Packages publishConfig
  - **Metadata Validation**: Enhanced package.json with proper registry settings
  - **Distribution Modes**: Support for both manual ZIP and npm package distribution

  This release significantly improves the CLI distribution infrastructure, provides comprehensive user support resources, and establishes a robust foundation for future development with enhanced documentation and automated publishing workflows.

## 0.1.0
